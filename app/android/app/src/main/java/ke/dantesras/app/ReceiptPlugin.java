package ke.dantesras.app;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;

/** Receipts: print through Android's printing screen, and send the PDF straight to WhatsApp. */
@CapacitorPlugin(name = "Receipt")
public class ReceiptPlugin extends Plugin {

    // keep the page alive until printing has started
    private WebView printView;

    @PluginMethod
    public void print(PluginCall call) {
        String html = call.getString("html", "");
        String name = call.getString("name", "Receipt");
        getActivity().runOnUiThread(() -> {
            WebView view = new WebView(getActivity());
            printView = view;
            view.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView v, String url) {
                    PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                    PrintDocumentAdapter adapter = v.createPrintDocumentAdapter(name);
                    // paper size: whatever the chosen printer uses (A4, or a receipt roll)
                    PrintAttributes attrs = new PrintAttributes.Builder()
                        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                        .build();
                    pm.print(name, adapter, attrs);
                    call.resolve();
                }
            });
            view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        });
    }

    @PluginMethod
    public void shareWhatsApp(PluginCall call) {
        String path = call.getString("path", "");
        String text = call.getString("text", "");
        String phone = call.getString("phone", null);
        try {
            Context ctx = getContext();
            File file = new File(Uri.parse(path).getPath());
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/pdf");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_TEXT, text);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (phone != null && !phone.isEmpty()) send.putExtra("jid", phone + "@s.whatsapp.net");

            for (String pkg : new String[] { "com.whatsapp", "com.whatsapp.w4b" }) {
                try {
                    Intent i = new Intent(send).setPackage(pkg);
                    getActivity().startActivity(i);
                    JSObject r = new JSObject();
                    r.put("app", pkg);
                    call.resolve(r);
                    return;
                } catch (ActivityNotFoundException ignored) {
                    // try the next one
                }
            }
            // no WhatsApp: the normal share sheet
            send.removeExtra("jid");
            getActivity().startActivity(Intent.createChooser(send, "Send the receipt"));
            JSObject r = new JSObject();
            r.put("app", "chooser");
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not open WhatsApp: " + e.getMessage());
        }
    }
}
