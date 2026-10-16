import os
from pathlib import Path
import subprocess
import unittest

SCRIPT=(Path(__file__).parents[1]/'control.js').read_text()

class ControlTests(unittest.TestCase):
    def run_control(self, payload, code=200):
        setup=f'''global.fetch=async()=>({{ok:{str(code==200).lower()},status:{code},json:async()=>({payload})}});'''
        return subprocess.run(['node','-e',setup+SCRIPT],capture_output=True,text=True,timeout=5,
            env=dict(os.environ,RELEASE_ACTION='drain',RELEASE_ID='fixture',RELEASE_CONTROL_TOKEN='never-print-this-token'))

    def test_unsupported_or_unauthorized_backend_cannot_open_release_gate(self):
        for body,status in [('{}',200),('{protocol:0}',200),('{}',403),('{}',503)]:
            result=self.run_control(body,status)
            self.assertNotEqual(result.returncode,0)
            self.assertNotIn('never-print-this-token',result.stdout+result.stderr)

    def test_different_release_cannot_take_over_drain(self):
        result=self.run_control('{protocol:1,ready:true,drain:{release_id:"different"}}')
        self.assertNotEqual(result.returncode,0)
        self.assertIn('ownership',result.stderr)

    def test_only_ready_owned_drain_passes(self):
        result=self.run_control('{protocol:1,ready:true,drain:{release_id:"fixture"}}')
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('"ready":true',result.stdout)
