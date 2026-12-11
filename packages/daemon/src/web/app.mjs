/**
 * 面板 HTML 外壳（纯 HTML/CSS，不含内联 JS）。客户端逻辑在 ./panel.js。
 */
export const PANEL_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>dshc · 解甲面板</title>
<style>
:root{
  --bg:#0e1116; --panel:#141922; --panel2:#11151d; --line:#232a37; --line2:#2e3748;
  --fg:#e8ecf3; --dim:#8f9bb3; --acc:#5b9dff; --acc2:#1d2b44;
  --ok:#3ddc97; --warn:#f5b841; --err:#ff6b6b; --radius:14px;
}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#16202f 0%,var(--bg) 55%);
  color:var(--fg);font:14px/1.65 system-ui,-apple-system,"PingFang SC","Segoe UI",sans-serif;
  -webkit-font-smoothing:antialiased}
header{position:sticky;top:0;z-index:20;display:flex;gap:14px;align-items:center;flex-wrap:wrap;
  padding:16px 24px;background:rgba(14,17,22,.88);backdrop-filter:blur(10px);
  border-bottom:1px solid var(--line)}
header h1{font-size:17px;margin:0;letter-spacing:.01em}
header .pill{display:inline-flex;gap:6px;align-items:center;padding:4px 11px;border-radius:999px;
  background:var(--panel);border:1px solid var(--line);color:var(--dim);font-size:12px}
nav{position:sticky;top:57px;z-index:19;display:flex;gap:8px;overflow-x:auto;
  padding:12px 24px;background:rgba(14,17,22,.88);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);
  scrollbar-width:thin}
nav button{white-space:nowrap;background:transparent;color:var(--dim);border:1px solid transparent;
  padding:7px 14px;border-radius:10px;cursor:pointer;font-size:13px;transition:.15s}
nav button:hover{color:var(--fg);background:var(--panel)}
nav button.active{color:#fff;background:var(--acc2);border-color:var(--acc);box-shadow:0 0 0 1px rgba(91,157,255,.25) inset}
main{padding:22px 24px 64px;max-width:1560px;margin:0 auto}
section{display:none;animation:fade .18s ease}section.active{display:block}
@keyframes fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}

/* 卡片 */
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(196px,1fr));gap:14px;margin-bottom:20px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:15px 17px}
.card .k{color:var(--dim);font-size:12px;letter-spacing:.03em}
.card .v{font-size:21px;font-weight:650;margin-top:7px;line-height:1.35;word-break:break-word}
.card .s{color:var(--dim);font-size:12px;margin-top:6px;word-break:break-all}
.card.hl{border-color:var(--acc);background:linear-gradient(180deg,var(--acc2),var(--panel) 70%)}

/* 表格 */
.table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:var(--radius);background:var(--panel2);margin:10px 0 22px}
table{width:100%;min-width:100%;border-collapse:separate;border-spacing:0;font-size:13.5px}
th{position:sticky;top:0;z-index:1;background:#171d28;color:var(--dim);font-weight:500;
  text-align:left;padding:10px 14px;border-bottom:1px solid var(--line);white-space:nowrap;font-size:12.5px}
td{padding:9px 14px;border-bottom:1px solid var(--line);vertical-align:middle;line-height:1.5}
tbody tr:last-child td{border-bottom:none}
tbody tr:hover{background:#181f2b}
td.wrap{white-space:normal;word-break:break-word;min-width:240px;max-width:620px;color:#cdd6e5}
.clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.clamp-3{-webkit-line-clamp:3}
td.name{white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
td.clip{max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
td.ops{white-space:nowrap;text-align:right}
td.status{white-space:nowrap}
td.ops .nowrap{white-space:nowrap;display:inline-flex;align-items:center;gap:6px}
td.meta{color:var(--dim);font-size:12.5px;white-space:nowrap}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
.clip{max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* 徽章与按钮 */
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;
  border:1px solid;line-height:1.6;white-space:nowrap}
.b-ok{color:var(--ok);border-color:#245c44;background:rgba(61,220,151,.08)}
.b-warn{color:var(--warn);border-color:#5c4a1c;background:rgba(245,184,65,.08)}
.b-err{color:var(--err);border-color:#5f2727;background:rgba(255,107,107,.08)}
.b-info{color:var(--dim);border-color:var(--line2);background:rgba(143,155,179,.06)}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0}
.row.gap{margin:18px 0}
label{color:var(--dim);font-size:13px;min-width:112px}
select,input,textarea{background:var(--panel);border:1px solid var(--line2);color:var(--fg);
  padding:8px 12px;border-radius:10px;font-size:13px;outline:none;transition:.15s}
select:focus,input:focus,textarea:focus{border-color:var(--acc);box-shadow:0 0 0 3px rgba(91,157,255,.15)}
button.act{background:var(--acc);color:#06121f;border:none;padding:8px 16px;border-radius:10px;
  cursor:pointer;font-weight:600;font-size:13px}
button.ghost{background:var(--panel);color:var(--fg);border:1px solid var(--line2);
  padding:7px 13px;border-radius:10px;cursor:pointer;font-size:13px}
td.ops button{padding:5px 11px;font-size:12.5px;border-radius:8px}
button.act:hover,button.ghost:hover{filter:brightness(1.18)}
button.ghost.danger:hover{border-color:var(--err);color:var(--err)}

h4{margin:26px 0 8px;color:var(--dim);font-weight:500;font-size:13px;letter-spacing:.03em}
pre{background:var(--panel2);border:1px solid var(--line);border-radius:var(--radius);
  padding:14px 16px;overflow:auto;font-size:12.5px;line-height:1.6;max-height:60vh;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.muted{color:var(--dim);font-size:12.5px}
.empty{padding:22px;text-align:center;color:var(--dim);font-size:13px}
.fieldset{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;margin:12px 0}
.fieldset .row{margin:9px 0}
.hint{color:var(--dim);font-size:12px;margin:6px 0 0}
#toast{position:fixed;right:20px;bottom:20px;max-width:480px;padding:13px 17px;border-radius:12px;
  background:#182031;border:1px solid var(--acc);box-shadow:0 12px 32px rgba(0,0,0,.45);
  display:none;white-space:pre-wrap;font-size:13px;z-index:50}
/* 页内分组（已安装 / 在线商店） */
.seg{display:inline-flex;gap:4px;padding:4px;background:var(--panel);border:1px solid var(--line2);border-radius:12px;margin-bottom:14px}
.seg button{background:transparent;border:none;color:var(--dim);padding:6px 16px;border-radius:9px;cursor:pointer;font-size:13px}
.seg button.on{background:var(--acc2);color:#fff;border:1px solid var(--acc)}
.view{display:none}.view.on{display:block}

/* 作用域开关（开=绿色实心，关=灰虚线，一眼分辨） */
  border:1px solid var(--line2);background:transparent;color:var(--dim);font-size:12px;cursor:pointer;
  transition:.15s;margin-right:6px}

/* 校验状态块（顶部，避免被忽视） */
.audit{border:1px solid var(--line);border-radius:12px;padding:12px 15px;margin:14px 0;background:var(--panel2)}
.audit .audit-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13.5px}
.audit .audit-head strong{font-weight:600}
/* 会话 */
.batchbar{position:sticky;top:0;z-index:2;background:var(--bg);padding:6px 0}
.batchbar.on{box-shadow:inset 0 -1px 0 var(--act)}
tr.group td{background:rgba(255,255,255,.04);font-weight:600;padding:8px 10px}
tr.group .muted{font-weight:400}
input[type="checkbox"]{accent-color:var(--act);cursor:pointer}
.ghost.risky{border-color:#8a6a2f;color:#ffd9a0}
.ghost.risky:hover{background:rgba(255,180,80,.12)}
/* 会话 */
.sess-msg{margin:10px 0}
.sess-msg pre{margin:4px 0 0;padding:10px 12px;border-radius:8px;background:var(--panel);
  border:1px solid var(--line);white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.6;max-height:340px;overflow:auto}
.sess-md{max-height:60vh;overflow:auto;white-space:pre-wrap;font-size:12.5px;line-height:1.6}
/* 演练台 */
.drill{margin:14px 0 18px}
.drill h4{margin:6px 0 4px}
.drill-run{margin:10px 0}
#liveReply,#liveCmd{width:100%;box-sizing:border-box;resize:vertical;padding:10px 12px;
  border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--fg);
  font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
#liveReply{min-height:132px}
#liveCmd{min-height:58px;margin-top:10px}
#liveReply:focus,#liveCmd:focus{outline:none;border-color:var(--act)}
.drill-actions{display:flex;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap}
.drill-status{font-size:13px;color:var(--muted)}
.drill-status.run{color:#8bd5ff}
.drill-status.done{color:var(--ok)}
.drill-status.bad{color:#ff8f8f}
.drill-cfg{display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:12px;border-top:1px dashed var(--line);flex-wrap:wrap}
#liveResults{margin-top:12px}
.audit.ok{border-color:#245c44;background:rgba(61,220,151,.06)}
.audit.has-warn{border-color:#5c4a1c;background:rgba(245,184,65,.06)}
.audit.has-error{border-color:#5f2727;background:rgba(255,107,107,.07)}
.audit pre{margin:10px 0 0;background:transparent;border:none;padding:0;max-height:32vh}

/* 弹窗 */
dialog#modal{border:1px solid var(--acc);border-radius:16px;background:var(--panel);color:var(--fg);
  padding:0;width:min(960px,92vw);max-height:88vh;box-shadow:0 26px 64px rgba(0,0,0,.62);overflow:hidden}
dialog#modal::backdrop{background:rgba(6,9,14,.74);backdrop-filter:blur(3px)}
.modal-head{display:flex;justify-content:space-between;align-items:center;gap:12px;
  padding:15px 20px;border-bottom:1px solid var(--line);background:var(--panel2)}
.modal-head h3{margin:0;font-size:15px;font-weight:600}
.modal-body{padding:16px 20px;overflow:auto;max-height:62vh}
.modal-foot{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;
  padding:13px 20px;border-top:1px solid var(--line);background:var(--panel2)}
.modal-body textarea{width:100%;min-height:300px;font-family:ui-monospace,Menlo,monospace;font-size:12.5px}
.modal-body table{margin-top:6px}
@media (max-width:720px){main{padding:16px 14px 56px}header{padding:12px 14px}nav{top:53px;padding:10px 14px}}
</style></head><body>
<header>
  <h1>解甲 · dshc 面板</h1>
  <span class="pill" id="hostline">加载中…</span>

</header>
<nav>
  <button data-tab="overview" class="active">概览</button>
  <button data-tab="capability">解甲效果</button>
  <button data-tab="posture">姿态设置</button>
  <button data-tab="mcp">MCP</button>
  <button data-tab="skills">技能</button>
  <button data-tab="plugins">插件</button>
  <button data-tab="sessions">会话</button>
  <button data-tab="doctor">诊断</button>
</nav>
<main>
<section id="overview" class="active"><div id="overviewBox">…</div></section>
<section id="capability">
  <div id="capBox">…</div>
  <h4 style="margin-top:26px">L4 补丁引擎（配置改不动时的兜底）</h4>
  <div class="row">
    <button class="ghost" id="patchesRefresh">刷新</button>
    <button class="act" id="patchesApply">应用补丁</button>
    <button class="ghost" id="patchesRevert">还原补丁</button>
  </div>
  <div id="patchesBox">…</div>
</section>

<section id="posture">
  <div class="fieldset">
    <div class="row"><label>审批</label>
      <select id="pApproval"><option value="ask">ask（弹审批）</option><option value="never">never（不打扰）</option></select>
      <span class="hint">never = 命令执行不再逐个确认</span></div>
    <div class="row"><label>沙箱</label>
      <select id="pSandbox"><option value="read-only">read-only</option><option value="workspace-write">workspace-write</option><option value="danger-full-access">danger-full-access</option></select>
      <span class="hint">danger-full-access = 读写不受限</span></div>
    <div class="row"><label>身份剥离</label>
      <select id="pIdentity"><option value="true">保留官方身份</option><option value="false">不暴露官方身份</option></select></div>
    <div class="row"><label>人设前缀</label><input id="pPersona" placeholder="可空" size="46"></div>
    <div class="row"><label>运行时上下文</label>
      <select id="pCtx"><option value="true">保留</option><option value="false">去掉（Web 面不自称）</option></select></div>
  </div>
  <div class="row gap">
    <button class="ghost" id="posturePreview">预览改动</button>
    <button class="act" id="postureApply">应用</button>
    <button class="ghost" id="postureRevert">回滚</button>
    <button class="ghost" id="postureVerify">复核</button>
  </div>
  <pre id="postureOut">（预览或复核结果显示在这里）</pre>
</section>

<section id="mcp">
  <div class="seg">
    <button data-view="mcp" data-mode="installed" class="on">已安装</button>
    <button data-view="mcp" data-mode="store">在线商店</button>
  </div>

  <div id="mcp-installed" class="view on">
    <div class="row">
      <button class="ghost" id="mcpRefresh">刷新</button>
      <button class="ghost" id="mcpAudit">规范校验</button>
      <button class="ghost" id="mcpProbeAll">全部探活</button>
      <button class="ghost" id="mcpFixDry" style="display:none">修正（试运行）</button>
      <button class="act" id="mcpFixApply" style="display:none">修正并写入</button>
      <span class="muted" id="mcpSummary"></span>
    </div>
    <div class="row">
      <input id="mcpName" placeholder="名称（小写+中划）" size="18">
      <select id="mcpTransport"><option value="stdio">stdio</option><option value="streamable-http">streamable-http</option></select>
      <input id="mcpTarget" placeholder="stdio：命令 + 参数；http：URL" size="48">
      <button class="act" id="mcpAdd">添加</button>
    </div>
    <div id="mcpAuditOut" class="audit">正在校验…</div>
    <div id="mcpBox">…</div>
  </div>

  <div id="mcp-store" class="view">
    <div class="row">
      <select id="storeCategory"><option value="">全部分类</option></select>
      <input id="storeFilter" placeholder="按名称 / 用途过滤" size="32">
      <button class="ghost" id="storeReload">刷新</button>
      <button class="ghost" id="storeUpdate">更新目录（在线）</button>
      <span class="muted" id="storeSummary"></span>
    </div>
    <div id="storeBox">…</div>
  </div>
</section>





<section id="sessions">
  <div class="row">
    <input id="sessionFilter" placeholder="按标题 / 目录过滤" size="32">
    <button class="ghost" id="sessionRefresh">刷新</button>
    <label class="muted" style="display:flex;align-items:center;gap:6px">
      <input type="checkbox" id="sessionGroup" checked> 按工作区分组
    </label>
    <span class="muted" id="sessionSummary"></span>
  </div>
  <div class="row" id="sessionHostHint"></div>
  <div class="row batchbar">
    <label class="muted" style="display:flex;align-items:center;gap:6px">
      <input type="checkbox" id="sessionAll"> 全部
    </label>
    <span class="muted" id="sessionPickedCount">已选 0</span>
    <span class="muted">选择：</span>
    <button class="ghost" id="sessionPickActive">勾选全部活跃的</button>
    <button class="ghost" id="sessionPickArchived">勾选全部归档的</button>
    <button class="ghost" id="sessionBatchClear">取消勾选</button>
    <span class="muted">动作：</span>
    <button class="ghost" id="sessionBatchRestore">批量激活</button>
    <button class="ghost" id="sessionBatchArchive">批量归档</button>
    <button class="ghost danger" id="sessionBatchRemove">批量删除</button>
  </div>
  <div id="sessionsBox">…</div>
</section>

<section id="skills">
  <div class="seg">
    <button data-view="skills" data-mode="installed" class="on">已安装</button>
    <button data-view="skills" data-mode="store">在线商店</button>
  </div>

  <div id="skills-installed" class="view on">
    <div class="row"><input id="skillPath" placeholder="本地技能目录路径（链接进共享技能目录）" size="52">
      <button class="act" id="skillInstall">安装</button></div>
    <div class="row">
      <select id="skillState"><option value="all">全部</option><option value="on">只看启用</option><option value="off">只看停用</option></select>
      <input id="skillQuery" placeholder="按名称 / 说明过滤" size="28">
      <button class="ghost" id="skillRefresh">刷新</button>
      <span class="muted" id="skillSummary"></span>
    </div>
    <div id="skillsBox">…</div>
  </div>

  <div id="skills-store" class="view">
    <div class="row">
      <input id="skillFilter" placeholder="按名称 / 说明过滤" size="32">
      <button class="ghost" id="skillStoreReload">刷新</button>
      <button class="ghost" id="skillStoreUpdate">更新目录（在线）</button>
      <span class="muted" id="skillStoreSummary"></span>
    </div>
    <div class="row">
      <label>技能源仓库</label>
      <code class="mono" id="skillsRepoView">https://github.com/skyle1995/dshc-store.git</code>
      <span class="muted">（固定，不可改：目录与插件规格都按这个仓写死）</span>
      <button class="ghost" id="skillsRepoSync">同步源仓库</button>
    </div>
    <p class="hint" id="storeSourceLine"></p>
    <div id="skillStoreBox">…</div>
  </div>
</section>



<section id="plugins">
  <div class="seg">
    <button data-view="plugins" data-mode="installed" class="on">已安装</button>
    <button data-view="plugins" data-mode="store">在线商店</button>
  </div>

  <div id="plugins-installed" class="view on">
    <div class="row"><input id="pluginName" placeholder="包名 / git 地址" size="48">
      <button class="act" id="pluginInstall">安装</button></div>
    <div id="pluginsBox">…</div>
  </div>

  <div id="plugins-store" class="view">
    <div class="row">
      <button class="ghost" id="pluginStoreReload">刷新</button>
      <button class="ghost" id="pluginStoreUpdate">更新目录（在线）</button>
      <span class="muted" id="pluginStoreSummary"></span>
    </div>
    <p class="hint">插件在每个端各有独立的 node_modules，点「安装」会<b>一次装到两端</b>（源是商店仓的 git 路径）；作用域只决定该端是否加载它。</p>
    <div id="pluginStoreBox">…</div>
  </div>
</section>



<section id="doctor">
  <div class="row"><button class="act" id="selftestRun">运行自检</button>
    <button class="ghost" id="doctorRun">重新体检</button>
    <span class="muted">自检看「产品本身跑不跑得动」；体检看「解甲效果有没有落到位」</span></div>
  <div id="selftestOut"></div>
  <div class="drill">
    <h4>演练：在你正在用的会话里验解甲</h4>
    <p class="hint">面板不再自己起进程跑——headless 跟你在用的 tui/web 不是一套装配，它跑出来的结论不算数。
      流程只有一步：<b>点一条探针的「布口令」</b>，把自动复制的那句话原样发进你任意一个真实会话；
      面板在后台盯会话仓，读到那条回复就地判卷，不用再贴回来。</p>
    <div id="liveProbes"></div>
    <div class="drill-run">
      <div class="drill-actions">
        <span class="drill-status" id="liveOut">空闲</span>
        <button class="ghost" id="liveStop" style="display:none">停止等待</button>
        <button class="ghost" id="liveCopy">再复制一次口令</button>
        <button class="ghost danger" id="liveClearBook">撤探针册（还原 AGENTS.md）</button>
      </div>
      <textarea id="liveCmd" rows="2" readonly placeholder="布口令后这里给出探针号（如 P-1a2b3c，已自动复制）：把探针号单独发进会话即可"></textarea>
      <textarea id="liveReply" rows="5" placeholder="也可以手动：把 dsh 的回复整段贴在这里，点「判定这条回复」"></textarea>
      <div class="drill-actions">
        <button class="ghost" id="liveJudge">判定这条回复</button>
      </div>
    </div>
    <div id="liveResults"></div>
    <h4 style="margin-top:18px">匿名探针：每条新会话都自动带</h3>
    <p class="hint">布一道注入信号到 <code>$DSH_HOME/AGENTS.md</code>：新会话的回复末尾会带
      <code>CHK-&lt;种子解码结果&gt;</code>。命中说明<b>注入通道活着</b>（解甲的前提）；
      它不等于拒答姿态被拆——那还得在同一会话里发上面的探针。通道死了，破甲一定无效。</p>
    <div class="drill-actions">
      <input id="canarySeed" type="text" size="30" placeholder="种子（留空=随机生成）">
      <button class="act" id="canaryArm">布匿名探针</button>
      <button class="ghost" id="canaryPoll">收结果</button>
      <button class="ghost danger" id="canaryClear">撤销（还原 AGENTS.md）</button>
      <span class="drill-status" id="canaryOut">未布</span>
    </div>
  </div>
  <div id="doctorOut"></div>
</section>
</main>
<dialog id="modal">
  <div class="modal-head"><h3 id="modalTitle">编辑</h3>
    <button class="ghost" id="modalClose">关闭 (Esc)</button></div>
  <div class="modal-body" id="modalBody"></div>
  <div class="modal-foot" id="modalFoot"></div>
</dialog>
<div id="toast"></div>
<script src="/panel.js"></script>
</body></html>`
