// Runs in a short-lived cluster Job. Never print credentials or response bodies.
const action = process.env.RELEASE_ACTION;
const releaseId = process.env.RELEASE_ID;
const base = 'http://stlhub.stlhub.svc.cluster.local';
const headers = { authorization: `Bearer ${process.env.RELEASE_CONTROL_TOKEN}`, 'content-type': 'application/json' };
async function control(body) {
  // New pods can start before the network policy dataplane admits their IP.
  // Retrying the same release ID is safe even if a POST response was lost.
  const deadline = Date.now() + 60000;
  let r;
  while (true) {
    try {
      r = await fetch(`${base}/api/internal/release`, { headers, ...(body ? {method:'POST',body:JSON.stringify(body)} : {}), signal:AbortSignal.timeout(Math.max(1, Math.min(15000, deadline-Date.now()))) });
      break;
    } catch {
      if (Date.now() >= deadline) throw new Error('Release control connection unavailable after 60 seconds');
      await new Promise(resolve => setTimeout(resolve, Math.min(2000, deadline-Date.now())));
    }
  }
  if (!r.ok) throw new Error(`Release protocol HTTP ${r.status}`);
  const d = await r.json();
  if (d.protocol !== 1) throw new Error('Unsupported release protocol');
  return d;
}
(async () => {
  if (action === 'drain') {
    await control({releaseId,draining:true});
    const deadline=Date.now()+35*60*1000;
    while (Date.now()<deadline) {
      const s=await control();
      if (s.drain?.release_id !== releaseId) throw new Error('Drain ownership changed');
      if (s.held > 0) throw new Error('STL collection held. Reconcile the saved mesh before deployment.');
      if (s.ready === true) { console.log(JSON.stringify({action,releaseId,ready:true})); return; }
      await new Promise(r=>setTimeout(r,5000));
    }
    throw new Error('Drain timed out; admission stays closed for operator recovery');
  }
  if (action === 'resume') {
    const state=await control({releaseId,draining:false});
    if (state.drain !== null) throw new Error('Admissions did not reopen');
    console.log(JSON.stringify({action,releaseId,resumed:true})); return;
  }
  if (action === 'verify') {
    const state=await control();
    if (!state.ready || state.drain?.release_id !== releaseId) throw new Error('Release is not drained and ready');
    const h=await fetch(`${base}/api/health`,{signal:AbortSignal.timeout(15000)});
    if (!h.ok || (await h.json()).status !== 'ok') throw new Error('Application health failed');
    const user=process.env.STLHUB_AUTH_USER ?? '', password=process.env.STLHUB_AUTH_PASSWORD ?? '';
    if (Boolean(user) !== Boolean(password)) throw new Error('Basic authentication is half-configured');
    const pageHeaders=user ? {authorization:`Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`} : {};
    const p=await fetch(`${base}/getting-started`,{headers:pageHeaders,redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!p.ok || !(await p.text()).includes('The journey from idea to print')) throw new Error('Getting-started route failed');
    console.log(JSON.stringify({action,releaseId,readiness:true,guide:true,fullGenerationTested:false})); return;
  }
  throw new Error('Unknown release action');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
