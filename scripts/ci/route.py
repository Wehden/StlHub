"""Choose CI from a fresh, credential-free runner capacity snapshot."""
import json
import os
from pathlib import Path
import time


def choose(event, kind, repository, ref, enabled, snapshot, now):
    trusted = (kind == 'push' and ref == 'refs/heads/main') or (
        kind == 'pull_request' and event.get('pull_request', {}).get('head', {}).get('repo', {}).get('full_name') == repository
    ) or (kind == 'workflow_dispatch' and ref == 'refs/heads/main')
    if not trusted or enabled != 'true':
        return 'hosted', 'Local CI disabled or event not eligible.'
    try:
        data = json.loads(snapshot)
        keys = ('schema', 'observed_at', 'capacity', 'online', 'busy', 'idle')
        if not isinstance(data, dict) or any(type(data.get(key)) is not int for key in keys):
            raise ValueError('invalid fields')
        if data['schema'] != 1 or data['capacity'] != 2:
            raise ValueError('unsupported schema/capacity')
        if not 0 <= data['busy'] <= data['online'] <= data['capacity']:
            raise ValueError('invalid counts')
        if data['idle'] != data['online'] - data['busy']:
            raise ValueError('inconsistent idle count')
        if not -15 <= now - data['observed_at'] <= 120:
            raise ValueError('stale or future observation')
        if data['idle'] == 0:
            return 'hosted', 'Both local slots busy or unavailable.'
    except (TypeError, ValueError):
        return 'hosted', 'Local capacity snapshot missing, invalid, or stale.'
    return 'local', 'Fresh snapshot reports an idle local CI slot (best-effort routing).'


def main():
    lane, reason = choose(json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text()),
                          os.environ['GITHUB_EVENT_NAME'], os.environ['GITHUB_REPOSITORY'],
                          os.environ['GITHUB_REF'], os.environ.get('LOCAL_ENABLED', ''),
                          os.environ.get('LOCAL_RUNNER_STATUS', ''), int(time.time()))
    print(f'{lane}: {reason}')
    with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
        output.write(f'lane={lane}\n')
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as output:
        output.write(f'CI lane: **{lane}**. {reason}\n')


if __name__ == '__main__':
    main()
