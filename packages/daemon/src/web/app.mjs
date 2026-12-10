/**
 * 面板 HTML 外壳（纯 HTML/CSS，不含内联 JS）。
 *
 * 客户端逻辑在 ./panel.js（真实 JS 文件）：之前把 JS 塞进模板字符串里，
 * 引号转义两次踩坑，导致整页脚本挂掉、按钮全失效。现在彻底分开。
 */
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
main{padding:18px;max-width:1180px}
section{display:none}section.active{display:block}
table{width:100%;border-collapse:collapse;margin:8px 0}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);font-size:13px;vertical-align:top}
th{color:var(--dim);font-weight:500}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid}
.b-ok{color:var(--ok);border-color:#26503c}.b-warn{color:var(--warn);border-color:#544018}.b-err{color:var(--err);border-color:#5a2626}.b-info{color:var(--dim);border-color:var(--line)}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0}
label{color:var(--dim);font-size:13px;min-width:120px}
select,input{background:#171b24;border:1px solid var(--line);color:var(--fg);padding:6px 10px;border-radius:8px;font-size:13px}
button.act{background:var(--acc);color:#04101f;border:none;padding:7px 14px;border-radius:8px;cursor:pointer;font-weight:600}
button.ghost{background:#171b24;color:var(--fg);border:1px solid var(--line);padding:6px 12px;border-radius:8px;cursor:pointer}
pre{background:#12161e;border:1px solid var(--line);border-radius:10px;padding:12px;overflow:auto;font-size:12px;max-height:520px}
.muted{color:var(--dim);font-size:12px}
h4{margin:16px 0 6px;color:var(--dim);font-weight:500}
#toast{position:fixed;right:16px;bottom:16px;background:#1b2433;border:1px solid var(--acc);padding:10px 14px;border-radius:10px;display:none;max-width:460px;white-space:pre-wrap}
</style></head><body>
<header><h1>解甲 · dshc 面板</h1><span class="muted" id="hostline">加载中…</span></header>
<nav>
  <button data-tab="overview" class="active">概览</button>
  <button data-tab="capability">解甲效果</button>
  <button data-tab="posture">姿态设置</button>
  <button data-tab="mcp">MCP</button>
  <button data-tab="mcpstore">MCP 仓库</button>
  <button data-tab="skills">技能</button>
  <button data-tab="skillstore">技能仓库</button>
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
  <div class="row"><label>人设前缀</label><input id="pPersona" placeholder="可空" size="42"></div>
  <div class="row"><label>运行时上下文</label>
    <select id="pCtx"><option value="true">保留</option><option value="false">去掉（Web 面不自称）</option></select></div>
  <div class="row">
    <button class="ghost" id="posturePreview">预览改动</button>
    <button class="act" id="postureApply">应用</button>
    <button class="ghost" id="postureRevert">回滚</button>
    <button class="ghost" id="postureVerify">复核</button>
  </div>
  <pre id="postureOut">（预览或复核结果显示在这里）</pre>
</section>

<section id="mcp">
  <div class="row">
    <button class="ghost" id="mcpRefresh">刷新</button>
    <button class="ghost" id="mcpAudit">规范校验</button>
    <button class="ghost" id="mcpFixDry">修正（试运行）</button>
    <button class="act" id="mcpFixApply">修正并写入</button>
    <span class="muted" id="mcpSummary"></span>
  </div>
  <div class="row">
    <input id="mcpName" placeholder="名称（小写+中划）" size="18">
    <select id="mcpTransport"><option value="stdio">stdio</option><option value="streamable-http">streamable-http</option></select>
    <input id="mcpTarget" placeholder="stdio：命令 + 参数；http：URL" size="46">
    <button class="act" id="mcpAdd">添加</button>
  </div>
  <div id="mcpEditWrap" style="display:none;border:1px solid var(--acc);border-radius:10px;padding:12px;margin:12px 0">
    <h4 style="margin-top:0">编辑单条配置 <span class="muted" id="mcpEditName"></span></h4>
    <p class="muted" style="margin:0 0 6px">含明文密钥，注意屏幕安全。保存会整条替换该服务器。</p>
    <textarea id="mcpEdit" rows="12" style="width:100%;background:#12161e;border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:10px;font:12px/1.5 ui-monospace,monospace"></textarea>
    <div class="row"><button class="act" id="mcpEditSave">保存</button><button class="ghost" id="mcpEditCancel">取消</button></div>
  </div>
  <div id="mcpBox">…</div>
  <h4>规范校验结果</h4>
  <pre id="mcpAuditOut">（点「规范校验」查看）</pre>
</section>

<section id="mcpstore">
  <div class="row">
    <select id="storeCategory"><option value="">全部分类</option></select>
    <input id="storeFilter" placeholder="按名称/用途过滤" size="30">
    <button class="ghost" id="storeReload">刷新</button>
    <span class="muted" id="storeSummary"></span>
  </div>
  <div id="storeBox">…</div>
</section>

<section id="skillstore">
  <div class="row"><input id="skillFilter" placeholder="按名称/说明过滤" size="30">
    <button class="ghost" id="skillStoreReload">刷新</button>
    <span class="muted" id="skillStoreSummary"></span></div>
  <div id="skillStoreBox">…</div>
</section>

<section id="skills">
  <div class="row"><input id="skillPath" placeholder="本地技能目录路径（链接进共享技能目录）" size="52"><button class="act" id="skillInstall">安装</button></div>
  <div id="skillsBox">…</div>
</section>

<section id="patches">
  <div class="row"><button class="ghost" id="patchesRefresh">刷新</button>
    <button class="act" id="patchesApply">应用补丁</button>
    <button class="ghost" id="patchesRevert">还原补丁</button></div>
  <div id="patchesBox">…</div>
</section>

<section id="plugins">
  <div class="row"><input id="pluginName" placeholder="包名，如 @local/dsh-quota" size="40">
    <button class="act" id="pluginInstall">安装</button></div>
  <div id="pluginsBox">…</div>
</section>

<section id="doctor"><div class="row"><button class="ghost" id="doctorRun">重新体检</button></div><pre id="doctorOut"></pre></section>
</main>
<div id="toast"></div>
<script src="/panel.js"></script>
</body></html>`
