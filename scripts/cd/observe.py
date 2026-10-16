"""Record public-route availability without retaining credentials or bodies."""
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

class Observer:
    def __init__(self, output, base='https://stl.wehden.com', interval=5):
        self.output, self.base, self.interval = output, base, interval
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.records = []

    def sample(self):
        routes = [('welcome', '/', False), ('sign-in-boundary', '/app', False)]
        cookie = os.environ.get('STLHUB_ACCEPTANCE_COOKIE')
        if cookie:
            routes.append(('authenticated-session', '/api/auth/session', True))
        opener = urllib.request.build_opener(NoRedirect())
        batch = []
        for name, path, authenticated in routes:
            started = time.time()
            request = urllib.request.Request(self.base + path, headers={'User-Agent': 'STLHub-ReleaseMonitor/1.0', **({'Cookie': cookie} if authenticated else {})})
            try:
                try:
                    response = opener.open(request, timeout=5)
                except urllib.error.HTTPError as error:
                    response = error
                with response:
                    status = response.code
                    location = urllib.parse.urlparse(response.headers.get('Location', ''))
                    ok = status == (204 if authenticated else 200) if name != 'sign-in-boundary' else status in (302,303,307) and location.scheme == 'https' and location.hostname is not None and location.hostname.endswith('.cloudflareaccess.com')
            except Exception:
                status, ok = None, False
            batch.append({'time': started, 'route': name, 'status': status, 'ok': ok,
                          'duration_s': round(time.time()-started,3)})
        self.records.extend(batch)
        self.output.write_text(json.dumps(self.records, indent=2)+'\n')
        return batch

    def run(self):
        while not self.stop.is_set():
            self.sample()
            self.stop.wait(self.interval)

    def start(self):
        self.sample()
        self.thread.start()

    def finish(self):
        self.stop.set()
        self.thread.join(timeout=20)
        if self.thread.is_alive():
            raise RuntimeError('Availability observer did not stop')
        latest = self.sample()
        failures = sum(not r['ok'] for r in self.records)
        return {'samples': len(self.records), 'failedSamples': failures,
                'authenticatedTested': bool(os.environ.get('STLHUB_ACCEPTANCE_COOKIE')),
                'finalRoutesOk': all(r['ok'] for r in latest),
                'note': 'Samples include rollout gaps; interval and request latency limit outage precision.'}
