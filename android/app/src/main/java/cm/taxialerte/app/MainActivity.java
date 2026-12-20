package cm.taxialerte.app;

import android.graphics.Color;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;
import java.util.ArrayDeque;
import java.util.Deque;

public class MainActivity extends BridgeActivity {

    private static final long SILENT_SOS_WINDOW_MS = 2000L;
    private static final int SILENT_SOS_PRESS_COUNT = 4;
    private final Deque<Long> volumeDownPresses = new ArrayDeque<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        EdgeToEdge.enable(
            this,
            SystemBarStyle.dark(Color.TRANSPARENT),
            SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
        );
        super.onCreate(savedInstanceState);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (
            event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_DOWN &&
            event.getAction() == KeyEvent.ACTION_DOWN &&
            event.getRepeatCount() == 0
        ) {
            long now = SystemClock.elapsedRealtime();
            Long first = volumeDownPresses.peekFirst();
            while (first != null && now - first > SILENT_SOS_WINDOW_MS) {
                volumeDownPresses.pollFirst();
                first = volumeDownPresses.peekFirst();
            }
            volumeDownPresses.addLast(now);
            if (volumeDownPresses.size() >= SILENT_SOS_PRESS_COUNT) {
                volumeDownPresses.clear();
                triggerSilentSos();
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private void triggerSilentSos() {
        if (bridge == null) return;
        WebView webView = bridge.getWebView();
        if (webView == null) return;
        webView.post(() ->
            webView.evaluateJavascript("window.taxiAlerteSilentSos && window.taxiAlerteSilentSos();", null)
        );
    }
}
