package com.tareqdubaee.pdfshield;
import android.app.*;
import android.os.*;
import android.content.*;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.*;
import android.widget.Toast;
import androidx.webkit.WebViewAssetLoader;
import androidx.core.content.FileProvider;
import java.io.*;
import java.util.UUID;

public class MainActivity extends Activity {
 private WebView web;
 private ValueCallback<Uri[]> chooser;
 private Uri cameraUri;
 private File cameraFile, pending;
 private String pendingName;
 private static final String ORIGIN="https://appassets.androidplatform.net";
 private void notice(String s){runOnUiThread(()->Toast.makeText(this,s,Toast.LENGTH_LONG).show());}
 @Override public void onCreate(Bundle b){
 super.onCreate(b);
 web=new WebView(this); setContentView(web);
 getWindow().setStatusBarColor(0xff0c0e12);getWindow().setNavigationBarColor(0xff0c0e12);
 WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(true);s.setBlockNetworkLoads(true);
 WebViewAssetLoader loader=new WebViewAssetLoader.Builder().addPathHandler("/assets/",new WebViewAssetLoader.AssetsPathHandler(this)).build();
 web.setWebViewClient(new WebViewClient(){
 @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
 WebResourceResponse response=loader.shouldInterceptRequest(r.getUrl());return response!=null?response:new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));}
 @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return true;}
 });
 web.addJavascriptInterface(new Bridge(),"ShieldNative");
 web.setWebChromeClient(new WebChromeClient(){
 @Override public boolean onShowFileChooser(WebView v,ValueCallback<Uri[]> cb,FileChooserParams p){
 if(chooser!=null)chooser.onReceiveValue(null);chooser=cb;cameraUri=null;
 try{
 if(p.isCaptureEnabled()){
 File dir=new File(getCacheDir(),"camera");dir.mkdirs();cameraFile=File.createTempFile("capture-",".jpg",dir);
 cameraUri=FileProvider.getUriForFile(MainActivity.this,getPackageName()+".files",cameraFile);
 Intent i=new Intent(MediaStore.ACTION_IMAGE_CAPTURE);i.putExtra(MediaStore.EXTRA_OUTPUT,cameraUri);i.setClipData(ClipData.newRawUri("capture",cameraUri));i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);startActivityForResult(i,10);
 }else startActivityForResult(p.createIntent(),10);
 }catch(Exception e){chooser.onReceiveValue(null);chooser=null;notice("Unable to open file picker or camera");}return true;
 }});
 web.loadUrl(ORIGIN+"/assets/index.html");
 }
 @Override protected void onActivityResult(int request,int result,Intent data){
 super.onActivityResult(request,result,data);
 if(request==10&&chooser!=null){Uri[] uris=result==RESULT_OK&&cameraUri!=null?new Uri[]{cameraUri}:WebChromeClient.FileChooserParams.parseResult(result,data);chooser.onReceiveValue(uris);chooser=null;if(result!=RESULT_OK&&cameraFile!=null)cameraFile.delete();cameraUri=null;cameraFile=null;}
 if(request==11&&pending!=null){File f=pending;pending=null;if(result==RESULT_OK&&data!=null&&data.getData()!=null){Uri dest=data.getData();new Thread(()->{try(InputStream in=new FileInputStream(f);OutputStream out=getContentResolver().openOutputStream(dest)){if(out==null)throw new IOException();byte[] buf=new byte[65536];int n;while((n=in.read(buf))!=-1)out.write(buf,0,n);notice("Saved successfully");}catch(Exception e){notice("Save failed");}finally{f.delete();}}).start();}else f.delete();}
 }
 class Bridge {
 private File current;private String name;
 @JavascriptInterface public synchronized void begin(String filename){try{if(current!=null)current.delete();name=filename.replaceAll("[^a-zA-Z0-9._ -]","_");if(name.isEmpty()||name.equals(".")||name.equals(".."))name="document.pdf";File dir=new File(new File(getCacheDir(),"exports"),UUID.randomUUID().toString());dir.mkdirs();current=new File(dir,name);if(!current.createNewFile())throw new IOException();}catch(Exception e){current=null;throw new IllegalStateException("Cannot create output");}}
 @JavascriptInterface public synchronized void append(String chunk){if(current==null)throw new IllegalStateException("No output");try(FileOutputStream out=new FileOutputStream(current,true)){out.write(android.util.Base64.decode(chunk,android.util.Base64.DEFAULT));}catch(Exception e){throw new IllegalStateException("Cannot write output");}}
 @JavascriptInterface public synchronized void finish(String mime,boolean share){File f=current;String n=name;current=null;if(f==null)return;runOnUiThread(()->{try{if(share){Uri u=FileProvider.getUriForFile(MainActivity.this,getPackageName()+".files",f);Intent i=new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM,u);i.setClipData(ClipData.newRawUri(n,u));i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);startActivity(Intent.createChooser(i,"Share PDF Shield output"));}else{if(pending!=null){f.delete();notice("Finish the previous save first");return;}pending=f;pendingName=n;Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime).putExtra(Intent.EXTRA_TITLE,n);startActivityForResult(i,11);}}catch(Exception e){f.delete();pending=null;notice("Unable to export file");}});}
 }
}
