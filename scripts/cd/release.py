#!/usr/bin/env python3
"""Main-only release gate and bounded Kubernetes image promotion."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import urllib.request

# Importable both as a CLI and by path-loaded unit tests.
sys.path.insert(0, str(Path(__file__).parent))
from observe import Observer

REPOSITORY = 'Wehden/StlHub'
COMPONENTS = {'app': 'stlhub', 'mesh': 'stlhub-mesh', 'welcome': 'stlhub-welcome'}
REGISTRY = 'laminarflow:30500/stlhub'
CRANE = 'gcr.io/go-containerregistry/crane@sha256:e78770b31258a3846f878036d9c1f63fbe4c871f9f56990bf77fd95c013e3c1b'


def run(args, *, data=None, timeout=120):
    return subprocess.run(args, input=data, text=True, capture_output=True, check=True, timeout=timeout).stdout.strip()


def github(path):
    request = urllib.request.Request('https://api.github.com/repos/' + REPOSITORY + '/' + path,
        headers={'Authorization': 'Bearer ' + os.environ['GH_TOKEN'], 'Accept': 'application/vnd.github+json'})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def eligible(event):
    job = event.get('workflow_run', {})
    return (event.get('repository', {}).get('full_name', '').lower() == REPOSITORY.lower()
        and job.get('head_repository', {}).get('full_name', '').lower() == REPOSITORY.lower()
        and job.get('event') == 'push' and job.get('head_branch') == 'main'
        # GitHub reports run-name as name; use the workflow path, not its display label.
        and isinstance(job.get('path'), str)
        and re.fullmatch(r'\.github/workflows/ci\.yml(?:@[A-Za-z0-9_./-]+)?', job['path']) is not None
        and job.get('conclusion') == 'success'
        and re.fullmatch('[0-9a-f]{40}', job.get('head_sha', '')) is not None)


def current(sha):
    if not re.fullmatch('[0-9a-f]{40}', sha):
        raise ValueError('Invalid release SHA')
    return github('git/ref/heads/main')['object']['sha'] == sha


def gate(event):
    if not eligible(event):
        return None
    sha = event['workflow_run']['head_sha']
    return sha if current(sha) else None


def kubectl(*args, data=None, timeout=120):
    return run(['kubectl', '-n', 'stlhub', *args], data=data, timeout=timeout)


def read_images(directory, sha):
    result = {}
    for component in COMPONENTS:
        image = (directory / (component + '.txt')).read_text().strip()
        if not re.fullmatch(re.escape(REGISTRY + '/' + component) + r'@sha256:[a-f0-9]{64}', image):
            raise ValueError('Invalid image digest for ' + component)
        result[component] = image
    if json.loads((directory / 'source.json').read_text())['sha'] != sha:
        raise ValueError('Images belong to a different source commit')
    return result


class ControlJobFailed(RuntimeError):
    """Kubernetes confirmed the control Job reached terminal Failed."""


def wait_for_control(name):
    deadline = time.monotonic() + 2250
    failure_reason = None
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            result = kubectl('get', 'job', name, '-o', 'json', timeout=min(120, remaining))
        except subprocess.TimeoutExpired:
            if failure_reason is None:
                raise
            break
        state = json.loads(result).get('status', {})
        conditions = {c['type']: c for c in state.get('conditions', []) if c.get('status') == 'True'}
        if 'Failed' in conditions:
            reason = conditions['Failed'].get('reason', 'unknown')
            raise ControlJobFailed(f'Release control job failed: {name} ({reason})')
        if 'FailureTarget' in conditions:
            # Failure is decided but a disconnected kubelet can delay pod termination.
            # Allow ordinary teardown to finish before requiring manual recovery.
            failure_reason = conditions['FailureTarget'].get('reason') or 'unknown'
            deadline = min(deadline, time.monotonic() + 30)
        elif state.get('succeeded', 0) > 0 and failure_reason is None:
            return name
        time.sleep(max(0, min(3, deadline - time.monotonic())))
    if failure_reason:
        raise RuntimeError(f'Release control job {name} hit FailureTarget ({failure_reason}), termination unconfirmed')
    raise RuntimeError('Release control job timed out: ' + name)


def control_name(action, release_id):
    return 'stlhub-control-' + release_id + '-' + action


def release_control(action, release_id, image):
    # Runs in-cluster with the release token and optional page credentials.
    # No production pod exec or
    # service-account token is available inside this Job.
    name = control_name(action, release_id)
    script = (Path(__file__).parent / 'control.js').read_text()
    manifest = {'apiVersion': 'batch/v1', 'kind': 'Job',
        'metadata': {'name': name, 'namespace': 'stlhub'},
        'spec': {'ttlSecondsAfterFinished': 604800, 'activeDeadlineSeconds': 2200, 'backoffLimit': 0,
            'template': {'metadata': {'labels': {'app.kubernetes.io/name': 'stlhub-release-control'}},
                'spec': {'restartPolicy': 'Never', 'automountServiceAccountToken': False,
                    # Keep production control on the general CPU tier, away from intermittent workers.
                    'nodeSelector': {'kubernetes.io/arch': 'amd64', 'localk8s.io/workload-tier': 'general'},
                    'securityContext': {'runAsNonRoot': True, 'runAsUser': 10001},
                    'containers': [{'name': 'control', 'image': image, 'command': ['node', '-e', script],
                        'env': [{'name': 'RELEASE_ID', 'value': release_id}, {'name': 'RELEASE_ACTION', 'value': action},
                            {'name': 'RELEASE_CONTROL_TOKEN', 'valueFrom': {'secretKeyRef': {'name': 'stlhub-release-control', 'key': 'token'}}}],
                        'securityContext': {'allowPrivilegeEscalation': False, 'readOnlyRootFilesystem': True, 'capabilities': {'drop': ['ALL']}},
                        'resources': {'requests': {'cpu': '50m', 'memory': '64Mi'}, 'limits': {'cpu': '500m', 'memory': '256Mi'}}}]}}}}
    if action == 'verify':
        env = manifest['spec']['template']['spec']['containers'][0]['env']
        for env_name, key in [('STLHUB_AUTH_USER', 'user'), ('STLHUB_AUTH_PASSWORD', 'password')]:
            env.append({'name': env_name, 'valueFrom': {'secretKeyRef': {
                'name': 'stlhub-auth', 'key': key, 'optional': True}}})
    kubectl('create', '-f', '-', data=json.dumps(manifest))
    return wait_for_control(name)


def promote(sha, directory, receipt_file):
    images = read_images(directory, sha)
    receipt = {'sha': sha, 'status': 'starting', 'images': images, 'previous': {}, 'deployed': []}
    def record():
        receipt_file.write_text(json.dumps(receipt, indent=2) + '\n')
    record()
    release_id = os.environ['GITHUB_RUN_ID'] + '-' + os.environ['GITHUB_RUN_ATTEMPT']
    observer = Observer(receipt_file.parent / 'availability.json')
    observer.start()
    drain_finished = False
    promotion_started = False
    try:
        if not current(sha):
            receipt['status'] = 'superseded'; return
        for component, deployment in COMPONENTS.items():
            existing = json.loads(kubectl('get', 'deployment', deployment, '-o', 'json'))
            pod = existing['spec']['template']['spec']
            if component == 'mesh' and not any(v.get('name') == 'work' and v.get('persistentVolumeClaim', {}).get('claimName') == 'stlhub-mesh-work' for v in pod.get('volumes', [])):
                raise RuntimeError('Durable mesh storage is not installed; follow the controlled bootstrap procedure')
            containers = pod['containers']
            receipt['previous'][component] = next(c['image'] for c in containers if c['name'] == component)
            if component == 'app':
                # Only non-secret model settings are retained for manual rollback.
                receipt['previousChatConfig'] = [entry for container in containers if container['name'] == component
                    for entry in container.get('env', []) if entry['name'] in ('OPENROUTER_MODEL', 'DESIGN_MODEL_POLICY')]
        receipt['drainJob'] = control_name('drain', release_id)
        record()
        try:
            release_control('drain', release_id, images['app'])
        except ControlJobFailed:
            drain_finished = True
            raise
        drain_finished = True
        cron = json.loads(kubectl('get', 'cronjob', 'stlhub-backup', '-o', 'json'))
        backup_name = 'stlhub-release-' + os.environ['GITHUB_RUN_ID'] + '-' + os.environ['GITHUB_RUN_ATTEMPT']
        backup = {'apiVersion': 'batch/v1', 'kind': 'Job', 'metadata': {'name': backup_name, 'namespace': 'stlhub'}, 'spec': cron['spec']['jobTemplate']['spec']}
        backup['spec'].update({'ttlSecondsAfterFinished': 604800, 'activeDeadlineSeconds': 1200, 'backoffLimit': 0})
        kubectl('create', '-f', '-', data=json.dumps(backup))
        receipt['backupJob'] = backup_name; record()
        kubectl('wait', '--for=condition=complete', 'job/' + backup_name, '--timeout=1250s', timeout=1270)
        # A newer merge during the build or backup makes this release stale.
        if not current(sha):
            release_control('resume', release_id, images['app'])
            receipt['status'] = 'superseded'; return
        # Mesh first so the app sees its matching backend on startup.
        for component in ['mesh', 'app', 'welcome']:
            deployment = COMPONENTS[component]
            patch = {'spec': {'template': {'metadata': {'annotations': {'stlhub.wehden.com/source-sha': sha}},
                'spec': {'containers': [{'name': component, 'image': images[component]}]}}}}
            if component == 'welcome':
                # Give ingress time to add the new endpoint and retire the old one.
                # Keep these settings aligned with k8s/welcome.yaml.
                patch['spec']['minReadySeconds'] = 5
                patch['spec']['template']['spec']['containers'][0]['lifecycle'] = {
                    'preStop': {'sleep': {'seconds': 5}}}
            if component == 'mesh':
                patch['spec']['template']['spec']['containers'][0]['env'] = [
                    {'name': 'TRELLIS_PROTOCOL', 'value': 'durable-v1'}]
            if component == 'app':
                # CD patches images rather than applying k8s/app.yaml. Carry the
                # admin configuration into the same drained rollout.
                patch['spec']['template']['spec']['containers'][0]['env'] = [{
                    'name': 'ADMIN_IDENTITIES', 'valueFrom': {'secretKeyRef': {
                        'name': 'stlhub-admin', 'key': 'identities', 'optional': True}}},
                    {'name': 'LAMINARAUTH_DIRECTORY_URL', 'value':
                     'http://laminarauth-stlhub-directory.laminarauth.svc:8083/v1/approved-users'},
                    {'name': 'LAMINARAUTH_DIRECTORY_TOKEN', 'valueFrom': {'secretKeyRef': {
                        'name': 'stlhub-approval-directory', 'key': 'token', 'optional': True}}},
                    {'name': 'OPENROUTER_MODEL', 'value': 'google/gemini-4-carbon'},
                    {'name': 'DESIGN_MODEL_POLICY', 'value': json.dumps({
                        'id': 'gemini-4-chat-v1', 'preferredModelIds': ['google/gemini-4-carbon'],
                        'maxPrice': {'prompt': 4, 'completion': 20, 'image': 0.000004, 'request': 0}})}]
            promotion_started = True
            kubectl('patch', 'deployment', deployment, '--type=strategic', '-p', json.dumps(patch))
            kubectl('rollout', 'status', 'deployment/' + deployment, '--timeout=300s', timeout=320)
            receipt['deployed'].append(component); record()
        receipt['verificationJob'] = release_control('verify', release_id, images['app'])
        receipt['acceptance'] = {'readiness': True, 'guide': True, 'fullGenerationTested': False}
        receipt['availability'] = observer.finish()
        if not receipt['availability']['finalRoutesOk']:
            raise RuntimeError('Public route acceptance failed; inspect availability receipt')
        receipt['resumeJob'] = release_control('resume', release_id, images['app'])
        receipt['status'] = 'ready'
        receipt['drainRecovery'] = None
    except Exception:
        receipt['status'] = 'failed'
        receipt['drainRecovery'] = {'releaseId': release_id, 'instruction': 'Inspect jobs and deployed versions; explicitly resume this release after reconciliation.'}
        # If no promotion was attempted, a failed drain/backup need not leave users
        # blocked. Reopen only after proving every deployment is still unchanged.
        # An unresolved drain pod could still POST after a premature resume.
        if drain_finished and not promotion_started:
            try:
                for component, deployment in COMPONENTS.items():
                    existing = json.loads(kubectl('get', 'deployment', deployment, '-o', 'json'))
                    image = next(c['image'] for c in existing['spec']['template']['spec']['containers'] if c['name'] == component)
                    if image != receipt['previous'][component]:
                        raise RuntimeError('Deployment changed outside this release')
                receipt['resumeJob'] = release_control('resume', release_id, images['app'])
                receipt['drainRecovery'] = None
            except Exception:
                pass  # Preserve the original release failure and explicit recovery instruction.

        # Do not restore an old database or image automatically across unknown migrations.
        raise
    finally:
        if observer.thread.is_alive():
            receipt['availability'] = observer.finish()
        record()


def publish(sha, artifacts, destination):
    if not current(sha):
        raise RuntimeError('Release superseded before publishing')
    destination.mkdir(parents=True, exist_ok=True)
    name = 'stlhub-publish-' + os.environ['GITHUB_RUN_ID'] + '-' + os.environ['GITHUB_RUN_ATTEMPT']
    manifest = {'apiVersion': 'v1', 'kind': 'Pod', 'metadata': {'name': name, 'namespace': 'stlhub-ci'},
        'spec': {'restartPolicy': 'Never', 'activeDeadlineSeconds': 1800, 'automountServiceAccountToken': False,
            'nodeSelector': {'kubernetes.io/hostname': 'standpunkt'},
            'securityContext': {'runAsUser': 1000, 'runAsGroup': 1000, 'fsGroup': 1000, 'runAsNonRoot': True, 'seccompProfile': {'type': 'RuntimeDefault'}},
            'containers': [{'name': 'publish', 'image': CRANE, 'command': ['/busybox/sh', '-c', 'sleep 1800'],
                'securityContext': {'allowPrivilegeEscalation': False, 'capabilities': {'drop': ['ALL']}},
                'resources': {'requests': {'cpu': '250m', 'memory': '256Mi'}, 'limits': {'cpu': '2', 'memory': '2Gi'}},
                'volumeMounts': [{'name': 'images', 'mountPath': '/images'}]}],
            'volumes': [{'name': 'images', 'emptyDir': {'sizeLimit': '12Gi'}}]}}
    prefix = ['kubectl', '-n', 'stlhub-ci']
    run(prefix + ['create', '-f', '-'], data=json.dumps(manifest))
    try:
        run(prefix + ['wait', '--for=condition=Ready', 'pod/' + name, '--timeout=180s'], timeout=200)
        for component in COMPONENTS:
            archive = artifacts / component / 'image.tar'
            run(prefix + ['cp', str(archive), name + ':/images/image.tar'], timeout=600)
            tag = REGISTRY + '/' + component + ':git-' + sha
            run(prefix + ['exec', name, '--', '/ko-app/crane', 'push', '/images/image.tar', tag, '--insecure'], timeout=600)
            digest = run(prefix + ['exec', name, '--', '/ko-app/crane', 'digest', tag, '--insecure'])
            image = REGISTRY + '/' + component + '@' + digest
            config = json.loads(run(prefix + ['exec', name, '--', '/ko-app/crane', 'config', image, '--insecure']))
            if config.get('config', {}).get('Labels', {}).get('org.opencontainers.image.revision') != sha:
                raise ValueError('Published image has the wrong source revision')
            (destination / (component + '.txt')).write_text(image + '\n')
        (destination / 'source.json').write_text(json.dumps({'sha': sha}))
        read_images(destination, sha)
    finally:
        run(prefix + ['delete', 'pod', name, '--wait=true', '--timeout=60s'], timeout=80)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['gate', 'publish', 'deploy'])
    parser.add_argument('--sha')
    parser.add_argument('--directory', type=Path, default=Path('release'))
    args = parser.parse_args()
    if args.action == 'gate':
        sha = gate(json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text()))
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            output.write('sha=' + (sha or '') + '\n')
    elif args.action == 'publish':
        publish(args.sha, args.directory / 'artifacts', args.directory / 'images')
    else:
        # Credentials exist only for this step, never in checkout/artifacts or the CI worker.
        with tempfile.TemporaryDirectory(prefix='stlhub-deploy-') as temp:
            config = Path(temp) / 'config'; config.write_text(os.environ.pop('PRODUCTION_KUBECONFIG')); config.chmod(0o600)
            os.environ['KUBECONFIG'] = str(config)
            promote(args.sha, args.directory / 'images', args.directory / 'receipt.json')

if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(error.stderr[-4000:] if error.stderr else str(error), file=sys.stderr)
        raise SystemExit(1)
