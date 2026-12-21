from pathlib import Path
import shutil, urllib.request
root=Path(__file__).resolve().parent.parent
dest=root/'android-wrapper/app/src/main/assets'
dest.mkdir(parents=True,exist_ok=True)
for name in ('index.html','styles.css','app.js','manifest.json'):
    shutil.copyfile(root/name,dest/name)
p=dest/'app.js'
s=p.read_text()
libs={'pdf-lib.min.js':'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js','pdf.min.js':'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js','pdf.worker.min.js':'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js','jszip.min.js':'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js','mammoth.browser.min.js':'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js','html2canvas.min.js':'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js','jspdf.umd.min.js':'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js','index.iife.js':'https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.js'}
import re
for name,url in libs.items():
    urllib.request.urlretrieve(url,dest/name)
    s=re.sub(r'https://[^"\s]+/'+re.escape(name), './'+name,s)
s=s.replace('if ("serviceWorker" in navigator)', 'if (false && "serviceWorker" in navigator)')
marker='  function triggerDownload(item) {'
assert marker in s
s=s.replace(marker,'''  let exporting = false;
  async function nativeExport(item, share) {
    if (!item || !item.blob || exporting) return;
    exporting = true;
    try {
      ShieldNative.begin(item.filename);
      for (let offset=0; offset<item.blob.size; offset+=196608) {
        const bytes = new Uint8Array(await item.blob.slice(offset,offset+196608).arrayBuffer());
        let binary = "";
        for (let i=0;i<bytes.length;i++) binary += String.fromCharCode(bytes[i]);
        ShieldNative.append(btoa(binary));
      }
      ShieldNative.finish(item.blob.type || "application/pdf",share);
    } catch(e) { alert("Export failed: "+e.message); }
    finally { exporting=false; }
  }
  function triggerDownload(item) {
    if (window.ShieldNative) { nativeExport(item,false); return; }''')
marker='  async function triggerAndroidShare(item) {'
assert marker in s
s=s.replace(marker,marker+'\n    if (window.ShieldNative) { await nativeExport(item,true); return; }')
p.write_text(s)
