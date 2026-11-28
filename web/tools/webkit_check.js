// Chạy giao diện ToolExcel trong WebKit của macOS (cùng bộ máy với Safari) — bắt lỗi chỉ Safari mới có.
//   osascript -l JavaScript web/tools/webkit_check.js <trang.html> <thư mục web> <file.xlsx> [chỉ số sheet=2] [cột HC=D] [cột HL=F] [dòng=6]
// In từng bước + lỗi JS bắt được; bước cuối là nội dung thanh lỗi đỏ (phải là "(không có)").
// Lưu ý: WebView chạy ẩn nên hẹn giờ bị hãm — bước "bấm Xử lý" có thể báo TIMEOUT dù đối chiếu vẫn xong.
ObjC.import('Cocoa'); ObjC.import('WebKit');
function run(argv) {
  const page = argv[0], dir = argv[1], b64 = $.NSData.dataWithContentsOfFile(argv[2]).base64EncodedStringWithOptions(0).js;
  const SI = argv[3] || '2', AI = argv[4] || 'D', ST = argv[5] || 'F', START = argv[6] || '6';
  const cfg = $.WKWebViewConfiguration.alloc.init;
  cfg.preferences.setValueForKey(true, 'allowFileAccessFromFileURLs');
  const hook = "window.__errs=[];window.addEventListener('error',e=>__errs.push('ERR '+e.message+' @'+(e.filename||'').split('/').pop()+':'+e.lineno+':'+e.colno+' '+(e.error&&e.error.stack||'')));window.addEventListener('unhandledrejection',e=>__errs.push('REJ '+(e.reason&&e.reason.stack||e.reason)));";
  cfg.userContentController.addUserScript($.WKUserScript.alloc.initWithSourceInjectionTimeForMainFrameOnly(hook, 0, true));
  const wv = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, 1366, 700), cfg);
  wv.loadFileURLAllowingReadAccessToURL($.NSURL.fileURLWithPath(page), $.NSURL.fileURLWithPath(dir));
  const spin = (s) => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(s));
  let n = 0;
  const step = (name, body, timeout) => {
    const tag = 'R' + (++n) + ':';
    const js = "(async()=>{try{const v=await (async()=>{" + body + "})();return 'OK '+String(v).slice(0,400);}catch(e){return 'THROW '+e+' | '+(e&&e.stack||'');}})().then(r=>{document.title='" + tag + "'+r+' || errs='+JSON.stringify(window.__errs.splice(0)).slice(0,1500);});";
    wv.evaluateJavaScriptCompletionHandler(js, function (res, err) {});
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 60000)) { spin(0.05); const t = wv.title.js || ''; if (t.startsWith(tag)) { console.log('- ' + name + ': ' + t.slice(tag.length)); return; } }
    console.log('- ' + name + ': TIMEOUT title=' + wv.title.js);
  };
  spin(3);
  step('sẵn sàng', "await TX.ui.ready; return navigator.userAgent.slice(0,120) + ' debug=' + !!TX.ui.debug.ready;");
  const C = "const c = TX.ui.main.state.tabs.compare;";
  step('nạp File thật', C + "const s=atob('" + b64 + "');const u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);await c._loadFile(new File([u],'pv7.xlsx'),'pv7.xlsx');return c.cbSheet.value;");
  step('bật Xem thử', C + "c.btnPv.click();return c.lbPreview.textContent.slice(0,120);");
  step('đổi sheet 3', C + "c.cbSheet.value=c.cbSheet.options[" + SI + "].value;c.cbSheet.dispatchEvent(new Event('change'));return [c.cbAi.value,c.cbSt.value,c.cbStt.value,c.lbPreview.textContent.slice(0,100)].join(' | ');");
  step('cột + dòng', C + "c.cbAi.value='" + AI + "';c.cbSt.value='" + ST + "';c.spStart.value='" + START + "';c.spStart.dispatchEvent(new Event('input'));return c.lbPreview.textContent.slice(0,160);");
  step('gọi thẳng _onSheet/_preview', C + "c._onSheet(c.cbSheet.value);c._preview();return 'ok';");
  step('bấm Xử lý', C + "c.btnRun.click();await new Promise(r=>setTimeout(r,5000));return c.lbSum.textContent;", 90000);
  step('chọn dòng đầu', C + "c.table.vt.select(0);await new Promise(r=>setTimeout(r,300));return c.info.textContent.slice(0,100);");
  step('thanh lỗi', "const e=document.getElementById('errbar');return e&&!e.hidden?e.textContent:'(không có)';");
}
