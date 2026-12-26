#!/usr/bin/env python3
"""Real Next + mesh HTTP lifecycle test with deterministic local GPU output.

Requires a built standalone app, mesh test dependencies, OpenSCAD and Xvfb.
All inference endpoints are closed local ports. Uses only temporary test data.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import argparse
import time

import httpx

ROOT = Path(__file__).resolve().parents[2]

def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]

def wait(check, timeout=60):
    deadline=time.monotonic()+timeout
    last=None
    while time.monotonic()<deadline:
        try:
            last=check()
            if last: return last
        except (httpx.HTTPError, KeyError): pass
        time.sleep(.2)
    raise RuntimeError(f'Acceptance timed out; last result: {last}')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('output', nargs='?', default='/tmp/stlhub-workflow-acceptance')
    parser.add_argument('--live-reference', type=Path, help='Explicitly run one real reconstruction of this saved image')
    parser.add_argument('--trellis-url', default='http://127.0.0.1:17860')
    parser.add_argument('--generated-brief', help='Explicitly run one paid image generation followed by live reconstruction')
    args=parser.parse_args()
    live = bool(args.live_reference or args.generated_brief)
    if args.generated_brief and not os.environ.get('STLHUB_TEST_IMAGE_KEY'):
        parser.error('STLHUB_TEST_IMAGE_KEY is required for generated-brief acceptance')
    output=Path(args.output)
    output.mkdir(parents=True,exist_ok=True)
    processes=[]
    logs=[]
    with tempfile.TemporaryDirectory(prefix='stlhub-workflow-') as tmp:
        work=output/'live-work' if live else Path(tmp)
        work.mkdir(exist_ok=True)
        def start(name,command,env):
            log=(output/(name+'.log')).open('w'); logs.append(log)
            child=subprocess.Popen(command,cwd=ROOT,env=env,stdout=log,stderr=log)
            processes.append(child); return child
        def stop(child):
            child.terminate()
            try: child.wait(timeout=10)
            except subprocess.TimeoutExpired: child.kill();child.wait()
        app_port,mesh_port=port(),port()
        token='isolated-release-test-'+'x'*32
        inherited={k:os.environ[k] for k in ('PATH','HOME','LANG') if k in os.environ}
        env=dict(inherited, NODE_ENV='production', STORAGE_ROOT=str(work/'app'), HOSTNAME='127.0.0.1', PORT=str(app_port),
                 NEXT_TELEMETRY_DISABLED='1', RELEASE_CONTROL_TOKEN=token,
                 MESH_SERVICE_URL=f'http://127.0.0.1:{mesh_port}', VLM_ENDPOINTS='http://127.0.0.1:9',
                 OLLAMA_BASE_URL='http://127.0.0.1:9/v1', OPENROUTER_BASE_URL='http://127.0.0.1:9',
                 OPENAI_BASE_URL='http://127.0.0.1:9', STL_HUB_KEY='', OPENAI_KEY='', OPENAI_API_KEY='',
                 TRELLIS_POLL_INTERVAL_MS='1000' if live else '100', DISPLAY=':198')
        if args.generated_brief:
            env['STL_HUB_KEY']=os.environ['STLHUB_TEST_IMAGE_KEY']
            env['OPENROUTER_BASE_URL']='https://openrouter.ai/api/v1'
        mesh_env=dict(inherited,PYTHONPATH=os.pathsep.join([str(ROOT/'mesh'),str(ROOT/'mesh/tests/fixtures')]),
                      MESH_WORK_ROOT=str(work/'mesh'),FIXTURE_NO_WORKER='1',RELEASE_CONTROL_TOKEN=token)
        if not live:
            # Exercise ordering with a backend that starts after the app.
            mesh_env['FIXTURE_START_DELAY_S']='2'
        if live:
            mesh_env.pop('FIXTURE_NO_WORKER')
            mesh_env['TRELLIS_URL']=args.trellis_url
            mesh_env['TRELLIS_TIMEOUT_S']='1200'
        mesh_cmd=[sys.executable,'-m','uvicorn','app.main:app' if live else 'restart_server:app','--host','127.0.0.1','--port',str(mesh_port)]
        runtime=work/'runtime'
        shutil.copytree(ROOT/'.next/standalone',runtime,symlinks=True,dirs_exist_ok=True)
        app_cmd=['node',str(runtime/'server.js')]
        (output/'source.json').write_text(json.dumps({'commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
          'app_entry_sha256':hashlib.sha256((runtime/'server.js').read_bytes()).hexdigest(),
          'mesh_jobs_sha256':hashlib.sha256((ROOT/'mesh/app/jobs.py').read_bytes()).hexdigest(),
          'mesh_main_sha256':hashlib.sha256((ROOT/'mesh/app/main.py').read_bytes()).hexdigest()},indent=2))
        try:
            start('xvfb',['Xvfb',':198','-screen','0','1024x768x24','-nolisten','tcp'],inherited)
            mesh=start('mesh-before',mesh_cmd,mesh_env)
            app=start('app-before',app_cmd,env)
            with httpx.Client(base_url=f'http://127.0.0.1:{app_port}',timeout=5) as client:
                wait(lambda: client.get('/api/health').status_code==200)
                wait(lambda: client.get(f'http://127.0.0.1:{mesh_port}/livez').status_code==200)
                identity={'X-Laminarauth-Identity':'release-test@example.invalid','X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'}
                release={'authorization':'Bearer '+token}
                response=client.post('/api/projects',headers=identity,json={'name':'Lifecycle fixture','brief':'Fixture cube','model':'qwen'})
                assert response.status_code==201, response.text
                project=response.json()['project']['id']
                if args.generated_brief:
                    response=client.post(f'/api/projects/{project}/generate',headers=identity,json={'method':'auto','message':args.generated_brief})
                else:
                    response=client.post(f'/api/projects/{project}/image',headers=identity,files={'image':('reference.png',args.live_reference.read_bytes() if args.live_reference else b'isolated fixture','image/png')},data={'mode':'auto'})
                assert response.status_code==202, response.text
                def current(): return client.get(f'/api/projects/{project}',headers=identity).json()
                def submitted():
                    data=current()
                    if data.get('tasks') and data['tasks'][0]['status']=='error':
                        raise RuntimeError(data['tasks'][0]['error'])
                    return (data.get('jobs') or [None])[0]
                job=wait(submitted,timeout=240 if args.generated_brief else 60)
                # A local job row precedes backend submission. Replace the mesh
                # process only after it has durably accepted this exact job.
                wait(lambda: client.get(f'http://127.0.0.1:{mesh_port}/jobs/{job["id"]}').status_code==200)
                assert client.get(f'/api/jobs/{job["id"]}').status_code==401
                drained=client.post('/api/internal/release',headers=release,json={'releaseId':'fixture-release','draining':True})
                assert drained.status_code==200 and not drained.json()['ready'], drained.text
                assert client.post(f'/api/projects/{project}/generate',headers=identity,json={'method':'auto'}).status_code==503
                if not live:
                    stop(mesh)
                    mesh_env.pop('FIXTURE_NO_WORKER')
                    mesh=start('mesh-after',mesh_cmd,mesh_env)
                def completed():
                    jobs=current()['jobs']
                    assert jobs[0]['status']!='error', jobs[0].get('error')
                    return jobs[0] if jobs[0]['status']=='done' else None
                finished=wait(completed, timeout=1260 if live else 60)
                stl=client.get(f'/api/files/{finished["generation_id"]}/stl',headers=identity)
                assert stl.status_code==200 and len(stl.content)>84
                checksum=hashlib.sha256(stl.content).hexdigest()
                (output/'model.stl').write_bytes(stl.content)
                import trimesh
                geometry=trimesh.load(output/'model.stl',force='mesh')
                assert len(geometry.vertices)>0 and len(geometry.faces)>0
                if not live:
                    # The asymmetric +Y-up service fixture must arrive Z-up
                    # in the app download exactly once through both restarts.
                    assert geometry.extents.tolist()==[20,30,60], geometry.extents
                if live:
                    (output/'geometry.json').write_text(json.dumps({'vertices':len(geometry.vertices),'faces':len(geometry.faces),'watertight':bool(geometry.is_watertight),'bounds':geometry.bounds.tolist()}))
                wait(lambda: client.get('/api/internal/release',headers=release).json().get('ready'))
                stop(app)
                app=start('app-after',app_cmd,env)
                wait(lambda: client.get('/api/health').status_code==200)
                state=client.get('/api/internal/release',headers=release).json()
                assert state['ready'] and state['drain']['release_id']=='fixture-release', state
                result=client.get(f'/api/files/{finished["generation_id"]}/stl',headers=identity)
                assert hashlib.sha256(result.content).hexdigest()==checksum
                thumbnail=client.get(f'/api/files/{finished["generation_id"]}/thumbnail',headers=identity)
                assert thumbnail.status_code==200 and thumbnail.content.startswith(b'\x89PNG\r\n\x1a\n')
                (output/'preview.png').write_bytes(thumbnail.content)
                other={**identity,'X-Laminarauth-Identity':'other@example.invalid'}
                assert client.get(f'/api/files/{finished["generation_id"]}/stl',headers=other).status_code==404
                assert client.post('/api/internal/release',headers=release,json={'releaseId':'fixture-release','draining':False}).status_code==200
                receipt={'scope':'isolated candidate using live TRELLIS; production app unchanged' if live else 'isolated HTTP; deterministic GPU fixture; no production or paid inference',
                         'project':project,'job':job['id'],'generation':finished['generation_id'],
                         'stl_sha256':checksum,'meshReplaced':not live,'appReplaced':True,'preview':True,'ownerIsolation':True,'drainPersisted':True,'imageGenerationTested':bool(args.generated_brief)}
                (output/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
                print(json.dumps(receipt))
        finally:
            for child in reversed(processes):
                if child.poll() is None: stop(child)
            for log in logs: log.close()

if __name__=='__main__': main()
