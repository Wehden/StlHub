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

    def test_held_result_fails_immediately_even_if_backend_claims_ready(self):
        for ready in ['true', 'false']:
            result = self.run_control('{protocol:1,held:1,ready:'+ready+',drain:{release_id:"fixture"}}')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('STL collection held', result.stderr)

    def test_only_ready_owned_drain_passes(self):
        result=self.run_control('{protocol:1,ready:true,drain:{release_id:"fixture"}}')
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('"ready":true',result.stdout)

    def test_verify_guide_with_optional_basic_auth(self):
        setup='''
        global.fetch=async(url,options={})=>{
          if(new URL(url).origin!=='http://stlhub.stlhub.svc.cluster.local') throw Error('wrong Service address');
          const auth=options.headers?.authorization;
          if(url.endsWith('/api/internal/release')) {
            if(auth!=='Bearer never-print-this-token') throw Error('wrong control authentication');
            return {ok:true,json:async()=>({protocol:1,ready:true,drain:{release_id:'fixture'}})};
          }
          if(url.endsWith('/api/health')) return {ok:true,json:async()=>({status:'ok'})};
          if(url.endsWith('/getting-started')) {
            const expected=process.env.EXPECT_BASIC==='1' ? 'Basic '+Buffer.from('fixture-user:fixture-password').toString('base64') : undefined;
            return {ok:auth===expected,text:async()=> 'The journey from idea to print'};
          }
          throw Error('unexpected route');
        };
        '''
        for user,password,enabled,success in [('', '',False,True),('fixture-user','fixture-password',True,True),('fixture-user','wrong',True,False),('fixture-user','',True,False)]:
            with self.subTest(user=user,enabled=enabled,success=success):
                result=subprocess.run(['node','-e',setup+SCRIPT],capture_output=True,text=True,timeout=5,
                    env=dict(os.environ,RELEASE_ACTION='verify',RELEASE_ID='fixture',RELEASE_CONTROL_TOKEN='never-print-this-token',
                             STLHUB_AUTH_USER=user,STLHUB_AUTH_PASSWORD=password,EXPECT_BASIC='1' if enabled else '0'))
                self.assertEqual(result.returncode==0,success,result.stderr)
                for secret in ['never-print-this-token','fixture-password']:
                    self.assertNotIn(secret,result.stdout+result.stderr)

    def test_connection_startup_race_retries_same_drain_request(self):
        setup = """
        let calls=0;
        global.setTimeout=(callback)=>{callback();return 0;};
        global.fetch=async(url,options)=>{
          calls++;
          if(calls<=3) {
            if(JSON.parse(options.body).releaseId!=='fixture') throw Error('wrong owner');
            throw Error('connect ECONNREFUSED');
          }
          if(calls===4 && JSON.parse(options.body).draining!==true) throw Error('lost drain');
          return {ok:true,json:async()=>({protocol:1,ready:true,drain:{release_id:'fixture'}})};
        };
        process.on('exit',()=>{if(calls!==5)process.exitCode=1;});
        """
        result=subprocess.run(['node','-e',setup+SCRIPT],capture_output=True,text=True,timeout=5,
            env=dict(os.environ,RELEASE_ACTION='drain',RELEASE_ID='fixture',RELEASE_CONTROL_TOKEN='never-print-this-token'))
        self.assertEqual(result.returncode,0,result.stderr)

    def test_connection_retry_is_bounded_and_does_not_log_errors_with_secrets(self):
        setup = """
        let now=0;
        Date.now=()=>now;
        global.setTimeout=(callback,ms)=>{now+=ms;callback();return 0;};
        global.fetch=async()=>{throw Error('never-print-this-token');};
        """
        result=subprocess.run(['node','-e',setup+SCRIPT],capture_output=True,text=True,timeout=5,
            env=dict(os.environ,RELEASE_ACTION='drain',RELEASE_ID='fixture',RELEASE_CONTROL_TOKEN='never-print-this-token'))
        self.assertNotEqual(result.returncode,0)
        self.assertIn('after 60 seconds',result.stderr)
        self.assertNotIn('never-print-this-token',result.stdout+result.stderr)
