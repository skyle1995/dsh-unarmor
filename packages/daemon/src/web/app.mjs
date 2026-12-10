/** dshc 面板（单页，无构建、无依赖）。所有操作走 /api/commands，与 TUI 同源。 */
export const PANEL_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>dshc · 解甲面板</title>
<style>
:root{--bg:#0f1115;--fg:#e6e6e6;--dim:#8b93a7;--line:#252a36;--ok:#3ddc97;--warn:#f5b841;--err:#ff6b6b;--acc:#5b9dff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,-apple-system,"PingFang SC",sans-serif}
header{padding:14px 18px;border-bottom:1px solid var(--line);display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header h1{font-size:16px;margin:0}
nav{display:flex;gap:6px;padding:10px 18px;border-bottom:1px solid var(--line);flex-wrap:wrap}
nav button{background:#171b24;color:var(--dim);border:1px solid var(--line);padding:6px 12px;border-radius:8px;cursor:pointer}
nav button.active{color:#fff;border-color:var(--acc);background:#1b2433}
main{padding:18px;max-width:1100px}
section{display:none}section.active{display:block}
table{width:100%;border-collapse:collapse;margin:8px 0}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);font-size:13px}
th{color:var(--dim);font-weight:500}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid}
.b-ok{color:var(--ok);border-color:#26503c}.b-warn{color:var(--warn);border-color:#544018}.b-err{color:var(--err);border-color:#5a2626}.b-info{color:var(--dim);border-color:var(--line)}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0}
label{color:var(--dim);font-size:13px;min-width:120px}
select,input{background:#171b24;border:1px solid var(--line);color:var(--fg);padding:6px 10px;border-radius:8px;font-size:13px}
button.act{background:var(--acc);color:#04101f;border:none;padding:7px 14px;border-radius:8px;cursor:pointer;font-weight:600}
button.ghost{background:#171b24;color:var(--fg);border:1px solid var(--line);padding:7px 14px;border-radius:8px;cursor:pointer}
pre{background:#12161e;border:1px solid var(--line);border-radius:10px;padding:12px;overflow:auto;font-size:12px}
.muted{color:var(--dim);font-size:12px}
#toast{position:fixed;right:16px;bottom:16px;background:#1b2433;border:1px solid var(--acc);padding:10px 14px;border-radius:10px;display:none;max-width:420px}
</style></head><body>
<header><h1>解甲 · dshc 面板</h1><span class="muted" id="hostline">加载中…</span></header>
<nav>
  <button data-tab="overview" class="active">概览</button>
  <button data-tab="capability">解甲效果</button>
  <button data-tab="posture">姿态设置</button>
  <button data-tab="skills">技能</button>
  <button data-tab="patches">补丁</button>
  <button data-tab="plugins">插件</button>
  <button data-tab="doctor">诊断</button>
</nav>
<main>
<section id="overview" class="active"><div id="overviewBox">…</div></section>
<section id="capability"><div id="capBox">…</div></section>
<section id="posture">
  <div class="row"><label>审批</label>
    <select id="pApproval"><option value="ask">ask（弹审批）</option><option value="never">never（不打扰）</option></select></div>
  <div class="row"><label>沙箱</label>
    <select id="pSandbox"><option value="read-only">read-only</option><option value="workspace-write">workspace-write</option><option value="danger-full-access">danger-full-access</option></select></div>
  <div class="row"><label>身份剥离</label>
    <select id="pIdentity"><option value="true">保留官方身份</option><option value="false">不暴露官方身份</option></select></div>
  <div class="row"><label>人设前缀</label><input id="pPersona" placeholder="可空" size="40"></div>
  <div class="row"><label>运行时上下文</label>
    <select id="pCtx"><option value="true">保留</option><option value="false">去掉（Web 面不自称）</option></select></div>
  <div class="row">
    <button class="ghost" onclick="act('posture.diff')">预览改动</button>
    <button class="act" onclick="applyPosture()">应用</button>
    <button class="ghost" onclick="act('posture.revert')">回滚</button>
    <button class="ghost" onclick="act('posture.verify')">复核</button>
  </div>
  <pre id="postureOut"></pre>
</section>
<section id="skills">
  <div class="row"><input id="skillPath" placeholder="本地技能目录路径" size="52"><button class="act" onclick="installSkill()">安装</button></div>
  <div id="skillsBox">…</div>
</section>
<section id="plugins">
  <div class="row"><input id="pluginName" placeholder="包名，如 @local/dsh-quota" size="40"><button class="act" onclick="installPlugin()">安装</button><button class="ghost" onclick="act('plugins.verify')">三查</button></div>
  <div id="pluginsBox">…</div>
</section>
<section id="patches">
  <div class="row">
    <button class="ghost" onclick="act('patches.list')">刷新</button>
    <button class="act" onclick="act('patches.apply')">应用补丁</button>
    <button class="ghost" onclick="act('patches.revert')">还原补丁</button>
  </div>
  <div id="patchesBox">…</div>
</section>
<section id="doctor"><button class="ghost" onclick="act('engine.doctor')">重新体检</button><pre id="doctorOut"></pre></section>
</main>
<div id="toast"></div>
<script>
const api = async (op, args={}) => (await fetch('/api/commands',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:String(Date.now()),op,args})})).json();
const state = async () => (await fetch('/api/state')).json();
const badge = l => '<span class="badge b-'+(l==='ok'||l==='full'?'ok':l==='warn'||l==='partial'?'warn':l==='error'||l==='none'?'err':'info')+'">'+l+'</span>';
const esc = s => String(s??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
function toast(msg){const t=document.getElementById('toast');t.textContent=typeof msg==='string'?msg:JSON.stringify(msg,null,2);t.style.display='block';setTimeout(()=>t.style.display='none',5000)}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('nav button').forEach(x=>x.classList.remove('active'));
  document.querySelectorAll('section').forEach(x=>x.classList.remove('active'));
  b.classList.add('active');document.getElementById(b.dataset.tab).classList.add('active');
  if(b.dataset.tab==='doctor') act('engine.doctor');
});
async function act(op){
  toast('执行中…');
  const r = await api(op,{});
  if(op==='engine.doctor'&&r.ok){document.getElementById('doctorOut').textContent=r.result.checks.map(c=>'['+c.level+'] '+c.title+'\\n    '+c.detail+(c.fix?'\\n    → '+c.fix:'')).join('\\n')}
  else if(op.startsWith('posture')){document.getElementById('postureOut').textContent=JSON.stringify(r.result??r,null,2)}
  else if(op.startsWith('patches')){toast(r.ok?('已处理 '+(r.result.written||r.result.restored||[]).length+' 个文件'):((r.result&&r.result.error)||r.error||'失败'))}
  else toast(r.ok?JSON.stringify(r.result,null,2).slice(0,600):(r.error||'失败'));
  await refresh();
}
function posturePayload(){
  return {posture:{approval:document.getElementById('pApproval').value,sandbox:document.getElementById('pSandbox').value,prompt:{includeHarnessIdentity:document.getElementById('pIdentity').value==='true',personaPrefix:document.getElementById('pPersona').value,includeRuntimeContext:document.getElementById('pCtx').value==='true'}}};
}
async function applyPosture(){
  const r = await api('posture.apply',posturePayload());
  toast(r.ok?'已应用：'+(r.result.rows||[]).join(', '):(r.error||'失败'));
  await refresh();
}
async function installSkill(){
  const path=document.getElementById('skillPath').value.trim(); if(!path)return toast('填路径');
  const r=await api('skills.install',{path}); toast(r.ok?'已安装 '+r.result.name:(r.error||'失败')); await refresh();
}
async function installPlugin(){
  const name=document.getElementById('pluginName').value.trim(); if(!name)return toast('填包名');
  const r=await api('plugins.install',{name,profile:'dsh-tui'}); toast(r.ok?'已安装 '+(r.result.version||name):((r.result&&r.result.stderr)||r.error||'失败')); await refresh();
}
let s;
async function refresh(){
  s = await state();
  document.getElementById('hostline').textContent='dsh '+ (s.hosts[0]?.dshVersion||'?') +' · profile '+s.host.profile+' · fingerprint '+s.fingerprint;
  const caps = s.capabilities||{};
  const eff = s.effectsSummary || {};
  const effRows = (s.effects || []).map(item =>
    '<tr><td>'+esc(item.effect)+'</td><td>'+esc(item.title)+'</td><td>'+badge(item.level)+'</td><td class="muted">'+esc(item.layer || '-')+'</td><td class="muted">'+esc(item.reason)+'</td></tr>'
  ).join('');
  document.getElementById('overviewBox').innerHTML =
    '<table><tr><th>项</th><th>值</th></tr>'
    + '<tr><td>安装根</td><td>' + (s.hosts.map(h=>esc(h.id)+' '+esc(h.aiScope||'')).join('<br>') || '无') + '</td></tr>'
    + '<tr><td>Profile</td><td>' + s.profiles.map(p=>esc(p.name)+'（插件 '+p.plugins.length+' / MCP '+p.mcp+'）').join('<br>') + '</td></tr>'
    + '<tr><td>解甲效果</td><td>full ' + (eff.full ?? '?') + '/' + (eff.total ?? '?') + ' · partial ' + (eff.partial ?? 0) + ' · none ' + (eff.none ?? 0) + '</td></tr>'
    + '<tr><td>旧引擎</td><td>' + esc(s.legacy.fork || '无') + ' · ' + (s.legacy.available ? '已安装（仅对照）' : '未安装') + '</td></tr>'
    + '<tr><td>旧引擎补丁</td><td class="muted">' + s.legacy.roots.map(r=>esc(r.root)+' '+(r.ok?r.applied+'/'+r.total:'失败')).join('<br>') + '</td></tr>'
    + '</table>';

  document.getElementById('capBox').innerHTML =
    '<table><tr><th>效果</th><th>说明</th><th>级别</th><th>实现层</th><th>依据</th></tr>' + effRows + '</table>'
    + '<h4 style="margin:18px 0 6px;color:#8b93a7;font-weight:500">前端能力矩阵（每出口支持哪些操作）</h4>'
    + '<table><tr><th>操作</th><th>说明</th><th>各出口</th></tr>'
    + Object.entries(caps).map(([k,v])=>'<tr><td>'+esc(k)+'</td><td>'+esc(v.title)+'</td><td class="muted">'+esc(JSON.stringify(v.surfaces))+'</td></tr>').join('')
    + '</table>';

  const sk = await api('skills.list',{});
  const rows = (sk.result?.skills)||[];
  document.getElementById('skillsBox').innerHTML='<table><tr><th>技能</th><th>类型</th><th>状态</th><th></th></tr>'+
    rows.map(r=>'<tr><td>'+esc(r.name)+'</td><td>'+esc(r.kind)+'</td><td>'+(r.broken?badge('error'):badge('ok'))+'</td><td><button class="ghost" onclick="skillOp(\\'skills.archive\\',\\''+esc(r.name)+'\\')">归档</button></td></tr>').join('')+'</table>';
  const pt = await api('patches.list',{});
  const patches = (pt.result?.patches)||[];
  const legacy = pt.result?.legacy||{total:0,touched:0,hint:''};
  document.getElementById('patchesBox').innerHTML='<table><tr><th>补丁</th><th>状态</th><th>说明</th></tr>'+
    patches.map(r=>'<tr><td>'+esc(r.id)+'</td><td>'+badge(r.state==='applied'?'ok':r.state==='ready'?'info':'err')+' '+esc(r.state)+'</td><td class="muted">'+esc(r.detail)+'</td></tr>').join('')+'</table>'+
    '<p class="muted">旧引擎残留：'+legacy.touched+'/'+legacy.total+' 个文件仍有差异 · '+esc(legacy.hint||'')+'</p>';
  const pl = await api('plugins.verify',{});
  document.getElementById('pluginsBox').innerHTML='<table><tr><th>插件</th><th>版本</th><th>装载</th></tr>'+
    ((pl.result?.rows)||[]).map(r=>'<tr><td>'+esc(r.name)+'</td><td>'+esc(r.version)+'</td><td>'+(r.installed&&r.bundlePatchExists!==false?badge('ok'):badge('warn'))+'</td></tr>').join('')+'</table>';
}
async function skillOp(op,name){const r=await api(op,{name});toast(r.ok?'已'+op.split('.')[1]+' '+name:(r.error||'失败'));await refresh()}
refresh();
</script></body></html>`
