import importlib.util
import os
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('observe',Path(__file__).parents[1]/'observe.py')
o=importlib.util.module_from_spec(spec);spec.loader.exec_module(o)

class ObserverTests(unittest.TestCase):
    def test_records_outage_and_recovery_without_secrets_or_login_false_positive(self):
        class Handler(BaseHTTPRequestHandler):
            failing=False
            def do_GET(self):
                if self.path=='/': status=503 if self.failing else 200
                elif self.path=='/app': status=302
                else: status=204 if self.headers.get('Cookie')=='private-cookie' else 401
                self.send_response(status)
                if status==302: self.send_header('Location','https://example.cloudflareaccess.com/login?secret=never-record')
                self.end_headers()
            def log_message(self,*args): pass
        server=HTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp,patch.dict(os.environ,{'STLHUB_ACCEPTANCE_COOKIE':'private-cookie'}):
                output=Path(temp)/'samples.json'
                observer=o.Observer(output,f'http://127.0.0.1:{server.server_port}')
                self.assertTrue(all(r['ok'] for r in observer.sample()))
                Handler.failing=True
                self.assertFalse(observer.sample()[0]['ok'])
                Handler.failing=False
                self.assertTrue(observer.sample()[0]['ok'])
                saved=output.read_text()
                self.assertNotIn('private-cookie',saved)
                self.assertNotIn('never-record',saved)
        finally:
            server.shutdown();server.server_close();thread.join()
