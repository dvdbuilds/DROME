const fs = require('fs');
const path = require('path');
const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

const WIDGET_PROVIDER_NAME = '.DromeExecutionWidgetProvider';
const LEGACY_WIDGET_PROVIDER_NAME = '.DromeCaptureWidgetProvider';
const WIDGET_ACTION_RECEIVER_NAME = '.DromeWidgetActionReceiver';
const WIDGET_ACTION_SERVICE_NAME = '.DromeWidgetActionService';
const WIDGET_ACTION_ACTIVITY_NAME = '.DromeWidgetActionActivity';
const WIDGET_PROVIDER_RESOURCE = '@xml/drome_execution_widget_info';

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function writeFile(filePath, contents) {
  ensureDir(filePath);
  fs.writeFileSync(filePath, contents);
}

function getWidgetProviderJava(packageName) {
  return `package ${packageName};

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Log;
import android.widget.RemoteViews;

public class DromeExecutionWidgetProvider extends AppWidgetProvider {
  private static final String HOME_URI = "drome://";
  private static final String DONE_URI = "drome://widget-action?action=complete";
  private static final String LOCK_IN_URI = "drome://widget-action?action=lock-in";
  private static final String TAG = "DromeWidget";

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    for (int appWidgetId : appWidgetIds) {
      updateWidget(context, appWidgetManager, appWidgetId);
    }
  }

  private static PendingIntent openDromeIntent(Context context, int requestCode, String uri) {
    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri));
    intent.setPackage(context.getPackageName());
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
    );
  }

  private static PendingIntent completeTaskIntent(Context context, int requestCode, String taskId) {
    Intent intent = new Intent(context, DromeWidgetActionReceiver.class);
    intent.setAction(DromeWidgetActionReceiver.ACTION_COMPLETE);
    intent.putExtra(DromeWidgetActionReceiver.EXTRA_TASK_ID, taskId);

    return PendingIntent.getBroadcast(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
    );
  }

  public static void updateAllWidgets(Context context) {
    AppWidgetManager appWidgetManager = AppWidgetManager.getInstance(context);
    ComponentName provider = new ComponentName(context, DromeExecutionWidgetProvider.class);
    int[] appWidgetIds = appWidgetManager.getAppWidgetIds(provider);
    for (int appWidgetId : appWidgetIds) {
      updateWidget(context, appWidgetManager, appWidgetId);
    }
  }

  private static String appendTaskId(String baseUri, String taskId) {
    if (taskId == null || taskId.trim().isEmpty()) {
      return baseUri;
    }

    String separator = baseUri.contains("?") ? "&" : "?";
    return baseUri + separator + "taskId=" + Uri.encode(taskId);
  }

  private static void updateWidget(Context context, AppWidgetManager appWidgetManager, int appWidgetId) {
    DromeWidgetSnapshotStore.Snapshot snapshot = DromeWidgetSnapshotStore.read(context);
    boolean hasTask = snapshot.taskId != null
      && !snapshot.taskId.trim().isEmpty()
      && snapshot.taskTitle != null
      && !snapshot.taskTitle.trim().isEmpty();
    boolean isCompleting = snapshot.isCompleting();
    boolean transientExpired = snapshot.isTransientExpired();
    Log.d(
      TAG,
      "provider read transientState=" + snapshot.transientState
        + " isCompleting=" + isCompleting
        + " transientExpired=" + transientExpired
    );

    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.drome_execution_widget);

    String fallbackContext = snapshot.dueText != null && !snapshot.dueText.trim().isEmpty()
      ? snapshot.dueText
      : "Your next action will appear here.";
    String title = isCompleting ? "Done" : (hasTask ? snapshot.taskTitle : "Open DROME");
    String contextText = isCompleting
      ? "Updating next action..."
      : hasTask
      ? (snapshot.dueText != null && !snapshot.dueText.trim().isEmpty() ? snapshot.dueText : "Next action")
      : fallbackContext;
    String progressText = isCompleting
      ? "Nice. Refreshing..."
      : hasTask
      ? snapshot.doneToday + (snapshot.doneToday == 1 ? " done today" : " done today")
      : "Open DROME to refresh.";
    if (isCompleting) {
      Log.d(TAG, "provider rendering completing feedback");
    }

    views.setTextViewText(R.id.drome_widget_task_title, title);
    views.setTextViewText(R.id.drome_widget_context, contextText);
    views.setProgressBar(R.id.drome_widget_progress, 100, hasTask || isCompleting ? snapshot.progressPercent : 0, false);
    views.setTextViewText(R.id.drome_widget_progress_text, progressText);

    views.setOnClickPendingIntent(
      R.id.drome_widget_root,
      openDromeIntent(context, appWidgetId * 10, HOME_URI)
    );
    views.setOnClickPendingIntent(
      R.id.drome_widget_done_button,
      hasTask
        ? completeTaskIntent(context, appWidgetId * 10 + 1, snapshot.taskId)
        : openDromeIntent(context, appWidgetId * 10 + 1, DONE_URI)
    );
    views.setOnClickPendingIntent(
      R.id.drome_widget_lock_in_button,
      openDromeIntent(context, appWidgetId * 10 + 2, hasTask ? appendTaskId(LOCK_IN_URI, snapshot.taskId) : LOCK_IN_URI)
    );

    // Done uses Android Headless JS so completion stays in React Native without opening UI.
    appWidgetManager.updateAppWidget(appWidgetId, views);
  }
}
`;
}

function getWidgetActionReceiverJava(packageName) {
  return `package ${packageName};

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Log;

import com.facebook.react.HeadlessJsTaskService;

public class DromeWidgetActionReceiver extends BroadcastReceiver {
  public static final String ACTION_COMPLETE = "${packageName}.DROME_WIDGET_COMPLETE";
  public static final String EXTRA_TASK_ID = "taskId";
  public static final String EXTRA_SOURCE = "source";
  private static final String TAG = "DromeWidget";

  @Override
  public void onReceive(Context context, Intent intent) {
    Log.d(TAG, "receiver received action=" + (intent != null ? intent.getAction() : "null"));
    if (intent == null || !ACTION_COMPLETE.equals(intent.getAction())) {
      return;
    }

    String taskId = intent.getStringExtra(EXTRA_TASK_ID);
    Log.d(TAG, "receiver has taskId=" + (taskId != null && !taskId.trim().isEmpty()));
    if (taskId == null || taskId.trim().isEmpty()) {
      return;
    }

    boolean completingWritten = DromeWidgetSnapshotStore.writeCompleting(context, taskId);
    Log.d(TAG, "receiver writeCompleting commitSuccess=" + completingWritten);
    DromeExecutionWidgetProvider.updateAllWidgets(context);
    Log.d(TAG, "receiver updateAllWidgets called after completing write");

    if (!startHeadlessCompletion(context, taskId, "android_widget_done_receiver")) {
      Log.w(TAG, "receiver start failed; trying no-display activity fallback");
      openNoDisplayActivityFallback(context, taskId);
    }
  }

  public static boolean startHeadlessCompletion(Context context, String taskId, String source) {
    if (taskId == null || taskId.trim().isEmpty()) {
      Log.d(TAG, "headless start skipped: missing taskId");
      return false;
    }

    try {
      Log.d(TAG, "attempting to start headless service source=" + source);
      Intent serviceIntent = new Intent(context, DromeWidgetActionService.class);
      serviceIntent.putExtra(EXTRA_TASK_ID, taskId);
      serviceIntent.putExtra(EXTRA_SOURCE, source);
      context.startService(serviceIntent);
      HeadlessJsTaskService.acquireWakeLockNow(context);
      Log.d(TAG, "service start success source=" + source);
      return true;
    } catch (Exception error) {
      Log.w(
        TAG,
        "headless service start failed class=" + error.getClass().getName() + " message=" + error.getMessage(),
        error
      );
      return false;
    }
  }

  private void openNoDisplayActivityFallback(Context context, String taskId) {
    try {
      Intent fallback = new Intent(context, DromeWidgetActionActivity.class);
      fallback.putExtra(EXTRA_TASK_ID, taskId);
      fallback.putExtra(EXTRA_SOURCE, "android_widget_done_activity");
      fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
      context.startActivity(fallback);
      Log.d(TAG, "no-display activity fallback started");
    } catch (Exception error) {
      Log.w(
        TAG,
        "no-display activity fallback failed class=" + error.getClass().getName() + " message=" + error.getMessage(),
        error
      );
      openDromeFallback(context, taskId);
    }
  }

  public static void openDromeFallback(Context context, String taskId) {
    try {
      String uri = "drome://widget-action?action=complete&taskId=" + Uri.encode(taskId);
      Intent fallback = new Intent(Intent.ACTION_VIEW, Uri.parse(uri));
      fallback.setPackage(context.getPackageName());
      fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
      context.startActivity(fallback);
      Log.w(TAG, "visible app fallback opened");
    } catch (Exception error) {
      Log.w(
        TAG,
        "visible app fallback failed class=" + error.getClass().getName() + " message=" + error.getMessage(),
        error
      );
      // If Android refuses to open the fallback, do nothing. Never complete in native code.
    }
  }
}
`;
}

function getWidgetActionActivityJava(packageName) {
  return `package ${packageName};

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;

public class DromeWidgetActionActivity extends Activity {
  private static final String TAG = "DromeWidget";

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    overridePendingTransition(0, 0);

    String taskId = getIntent() != null
      ? getIntent().getStringExtra(DromeWidgetActionReceiver.EXTRA_TASK_ID)
      : null;
    Log.d(TAG, "no-display activity received hasTaskId=" + (taskId != null && !taskId.trim().isEmpty()));

    if (taskId != null && !taskId.trim().isEmpty()) {
      boolean started = DromeWidgetActionReceiver.startHeadlessCompletion(
        this,
        taskId,
        "android_widget_done_activity"
      );
      if (!started) {
        Log.w(TAG, "no-display activity could not start headless service; opening visible fallback");
        DromeWidgetActionReceiver.openDromeFallback(this, taskId);
      }
    }

    finish();
    overridePendingTransition(0, 0);
  }
}
`;
}

function getWidgetActionServiceJava(packageName) {
  return `package ${packageName};

import android.content.Intent;
import android.os.Bundle;

import androidx.annotation.Nullable;

import com.facebook.react.HeadlessJsTaskService;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.jstasks.HeadlessJsTaskConfig;

public class DromeWidgetActionService extends HeadlessJsTaskService {
  private static final String TASK_NAME = "DromeWidgetDoneTask";

  @Override
  @Nullable
  protected HeadlessJsTaskConfig getTaskConfig(Intent intent) {
    Bundle extras = intent != null ? intent.getExtras() : null;
    return new HeadlessJsTaskConfig(
      TASK_NAME,
      extras != null ? Arguments.fromBundle(extras) : Arguments.createMap(),
      30000,
      true
    );
  }
}
`;
}

function getWidgetSnapshotStoreJava(packageName) {
  return `package ${packageName};

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

public final class DromeWidgetSnapshotStore {
  private static final String PREFS_NAME = "drome_widget_snapshot";
  private static final String KEY_TASK_ID = "taskId";
  private static final String KEY_TASK_TITLE = "taskTitle";
  private static final String KEY_DUE_TEXT = "dueText";
  private static final String KEY_DONE_TODAY = "doneToday";
  private static final String KEY_TARGET_TODAY = "targetToday";
  private static final String KEY_PROGRESS_PERCENT = "progressPercent";
  private static final String KEY_UPDATED_AT = "updatedAt";
  private static final String KEY_TRANSIENT_STATE = "transientState";
  private static final String KEY_TRANSIENT_TASK_ID = "transientTaskId";
  private static final String KEY_TRANSIENT_UPDATED_AT = "transientUpdatedAt";
  private static final String TRANSIENT_COMPLETING = "completing";
  private static final long TRANSIENT_TTL_MS = 60000L;
  private static final String TAG = "DromeWidget";

  private DromeWidgetSnapshotStore() {}

  public static boolean write(
    Context context,
    String taskId,
    String taskTitle,
    String dueText,
    int doneToday,
    int targetToday,
    int progressPercent,
    String updatedAt
  ) {
    SharedPreferences.Editor editor = context
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit();

    putString(editor, KEY_TASK_ID, taskId);
    putString(editor, KEY_TASK_TITLE, taskTitle);
    putString(editor, KEY_DUE_TEXT, dueText);
    putString(editor, KEY_UPDATED_AT, updatedAt);
    editor.putInt(KEY_DONE_TODAY, Math.max(0, doneToday));
    editor.putInt(KEY_TARGET_TODAY, Math.max(0, targetToday));
    editor.putInt(KEY_PROGRESS_PERCENT, clampPercent(progressPercent));
    editor.remove(KEY_TRANSIENT_STATE);
    editor.remove(KEY_TRANSIENT_TASK_ID);
    editor.remove(KEY_TRANSIENT_UPDATED_AT);
    boolean commitSuccess = editor.commit();
    Log.d(TAG, "final snapshot write commit success=" + commitSuccess + " cleared transient state");
    return commitSuccess;
  }

  public static boolean writeCompleting(Context context, String taskId) {
    Log.d(TAG, "writeCompleting called hasTaskId=" + (taskId != null && !taskId.trim().isEmpty()));
    if (taskId == null || taskId.trim().isEmpty()) {
      return false;
    }

    SharedPreferences.Editor editor = context
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit();

    editor.putString(KEY_TRANSIENT_STATE, TRANSIENT_COMPLETING);
    editor.putString(KEY_TRANSIENT_TASK_ID, taskId);
    editor.putLong(KEY_TRANSIENT_UPDATED_AT, System.currentTimeMillis());
    boolean commitSuccess = editor.commit();
    Log.d(TAG, "writeCompleting commit success=" + commitSuccess);
    return commitSuccess;
  }

  private static void putString(SharedPreferences.Editor editor, String key, String value) {
    if (value == null || value.trim().isEmpty()) {
      editor.remove(key);
      return;
    }

    editor.putString(key, value);
  }

  private static int clampPercent(int value) {
    return Math.max(0, Math.min(100, value));
  }

  public static Snapshot read(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    return new Snapshot(
      prefs.getString(KEY_TASK_ID, null),
      prefs.getString(KEY_TASK_TITLE, null),
      prefs.getString(KEY_DUE_TEXT, null),
      prefs.getInt(KEY_DONE_TODAY, 0),
      prefs.getInt(KEY_TARGET_TODAY, 0),
      prefs.getInt(KEY_PROGRESS_PERCENT, 0),
      prefs.getString(KEY_UPDATED_AT, null),
      prefs.getString(KEY_TRANSIENT_STATE, null),
      prefs.getString(KEY_TRANSIENT_TASK_ID, null),
      prefs.getLong(KEY_TRANSIENT_UPDATED_AT, 0L)
    );
  }

  public static final class Snapshot {
    public final String taskId;
    public final String taskTitle;
    public final String dueText;
    public final int doneToday;
    public final int targetToday;
    public final int progressPercent;
    public final String updatedAt;
    public final String transientState;
    public final String transientTaskId;
    public final long transientUpdatedAt;

    Snapshot(
      String taskId,
      String taskTitle,
      String dueText,
      int doneToday,
      int targetToday,
      int progressPercent,
      String updatedAt,
      String transientState,
      String transientTaskId,
      long transientUpdatedAt
    ) {
      this.taskId = taskId;
      this.taskTitle = taskTitle;
      this.dueText = dueText;
      this.doneToday = doneToday;
      this.targetToday = targetToday;
      this.progressPercent = progressPercent;
      this.updatedAt = updatedAt;
      this.transientState = transientState;
      this.transientTaskId = transientTaskId;
      this.transientUpdatedAt = transientUpdatedAt;
    }

    public boolean isCompleting() {
      if (!TRANSIENT_COMPLETING.equals(transientState)) {
        return false;
      }

      if (transientTaskId == null || transientTaskId.trim().isEmpty()) {
        return false;
      }

      return !isTransientExpired();
    }

    public boolean isTransientExpired() {
      if (!TRANSIENT_COMPLETING.equals(transientState)) {
        return false;
      }

      if (transientUpdatedAt <= 0L) {
        return true;
      }

      long ageMs = System.currentTimeMillis() - transientUpdatedAt;
      return ageMs < 0L || ageMs > TRANSIENT_TTL_MS;
    }
  }
}
`;
}

function getWidgetSnapshotModuleJava(packageName) {
  return `package ${packageName};

import androidx.annotation.NonNull;

import android.util.Log;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;

public class DromeWidgetSnapshotModule extends ReactContextBaseJavaModule {
  private static final String TAG = "DromeWidget";

  public DromeWidgetSnapshotModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @NonNull
  @Override
  public String getName() {
    return "DromeWidgetSnapshot";
  }

  @ReactMethod
  public void updateSnapshot(ReadableMap snapshot, Promise promise) {
    try {
      String taskId = getString(snapshot, "taskId");
      String taskTitle = getString(snapshot, "taskTitle");
      String dueText = getString(snapshot, "dueText");
      String updatedAt = getString(snapshot, "updatedAt");
      int doneToday = getInt(snapshot, "doneToday");
      int targetToday = getInt(snapshot, "targetToday");
      int progressPercent = getInt(snapshot, "progressPercent");

      boolean commitSuccess = DromeWidgetSnapshotStore.write(
        getReactApplicationContext(),
        taskId,
        taskTitle,
        dueText,
        doneToday,
        targetToday,
        progressPercent,
        updatedAt
      );
      Log.d(TAG, "final JS snapshot commitSuccess=" + commitSuccess);
      DromeExecutionWidgetProvider.updateAllWidgets(getReactApplicationContext());
      Log.d(TAG, "updateAllWidgets called after final JS snapshot");
      promise.resolve(true);
    } catch (Exception error) {
      promise.reject("E_DROME_WIDGET_SNAPSHOT", error);
    }
  }

  private String getString(ReadableMap snapshot, String key) {
    if (snapshot == null || !snapshot.hasKey(key) || snapshot.isNull(key)) {
      return null;
    }

    return snapshot.getString(key);
  }

  private int getInt(ReadableMap snapshot, String key) {
    if (snapshot == null || !snapshot.hasKey(key) || snapshot.isNull(key)) {
      return 0;
    }

    return (int) Math.round(snapshot.getDouble(key));
  }
}
`;
}

function getWidgetSnapshotPackageJava(packageName) {
  return `package ${packageName};

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class DromeWidgetSnapshotPackage implements ReactPackage {
  @Override
  public List<NativeModule> createNativeModules(ReactApplicationContext reactContext) {
    List<NativeModule> modules = new ArrayList<>();
    modules.add(new DromeWidgetSnapshotModule(reactContext));
    return modules;
  }

  @Override
  public List<ViewManager> createViewManagers(ReactApplicationContext reactContext) {
    return Collections.emptyList();
  }
}
`;
}

const widgetLayoutXml = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
  android:id="@+id/drome_widget_root"
  android:layout_width="match_parent"
  android:layout_height="match_parent"
  android:background="@drawable/drome_widget_background"
  android:clickable="true"
  android:focusable="true"
  android:orientation="vertical"
  android:padding="14dp">

  <TextView
    android:layout_width="wrap_content"
    android:layout_height="wrap_content"
    android:letterSpacing="0.08"
    android:text="DROME"
    android:textColor="#8EA6C9"
    android:textSize="11sp"
    android:textStyle="bold" />

  <TextView
    android:id="@+id/drome_widget_task_title"
    android:layout_width="match_parent"
    android:layout_height="0dp"
    android:layout_marginTop="8dp"
    android:layout_weight="1"
    android:ellipsize="end"
    android:gravity="bottom"
    android:maxLines="2"
    android:text="Open DROME"
    android:textColor="#F4F7FF"
    android:textSize="17sp"
    android:textStyle="bold" />

  <TextView
    android:id="@+id/drome_widget_context"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:layout_marginTop="4dp"
    android:ellipsize="end"
    android:maxLines="1"
    android:text="Your next action will appear here."
    android:textColor="#AAB6C7"
    android:textSize="12sp" />

  <ProgressBar
    android:id="@+id/drome_widget_progress"
    style="?android:attr/progressBarStyleHorizontal"
    android:layout_width="match_parent"
    android:layout_height="6dp"
    android:layout_marginTop="12dp"
    android:indeterminate="false"
    android:max="100"
    android:progress="0"
    android:progressDrawable="@drawable/drome_widget_progress" />

  <TextView
    android:id="@+id/drome_widget_progress_text"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:layout_marginTop="5dp"
    android:ellipsize="end"
    android:maxLines="1"
    android:text="Open DROME to refresh."
    android:textColor="#AAB6C7"
    android:textSize="11sp" />

  <LinearLayout
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:layout_marginTop="10dp"
    android:orientation="horizontal">

    <TextView
      android:id="@+id/drome_widget_done_button"
      android:layout_width="0dp"
      android:layout_height="36dp"
      android:layout_marginEnd="6dp"
      android:layout_weight="1"
      android:background="@drawable/drome_widget_primary_button"
      android:gravity="center"
      android:text="Done"
      android:textColor="#06101F"
      android:textSize="13sp"
      android:textStyle="bold" />

    <TextView
      android:id="@+id/drome_widget_lock_in_button"
      android:layout_width="0dp"
      android:layout_height="36dp"
      android:layout_marginStart="6dp"
      android:layout_weight="1"
      android:background="@drawable/drome_widget_secondary_button"
      android:gravity="center"
      android:text="Lock In"
      android:textColor="#F4F7FF"
      android:textSize="13sp"
      android:textStyle="bold" />
  </LinearLayout>
</LinearLayout>
`;

const widgetInfoXml = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
  android:initialLayout="@layout/drome_execution_widget"
  android:minHeight="120dp"
  android:minWidth="220dp"
  android:previewLayout="@layout/drome_execution_widget"
  android:resizeMode="horizontal|vertical"
  android:updatePeriodMillis="0"
  android:widgetCategory="home_screen" />
`;

const widgetBackgroundXml = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
  android:shape="rectangle">
  <solid android:color="#111722" />
  <corners android:radius="18dp" />
  <stroke
    android:width="1dp"
    android:color="#334763" />
</shape>
`;

const widgetProgressXml = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:id="@android:id/background">
    <shape android:shape="rectangle">
      <corners android:radius="6dp" />
      <solid android:color="#263348" />
    </shape>
  </item>
  <item android:id="@android:id/progress">
    <clip>
      <shape android:shape="rectangle">
        <corners android:radius="6dp" />
        <solid android:color="#86B7FF" />
      </shape>
    </clip>
  </item>
</layer-list>
`;

const widgetPrimaryButtonXml = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
  android:shape="rectangle">
  <solid android:color="#86B7FF" />
  <corners android:radius="12dp" />
</shape>
`;

const widgetSecondaryButtonXml = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
  android:shape="rectangle">
  <solid android:color="#223047" />
  <corners android:radius="12dp" />
  <stroke
    android:width="1dp"
    android:color="#3D5273" />
</shape>
`;

function ensureWidgetManifestEntries(androidManifest) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = (mainApplication.receiver ?? []).filter(
    (receiver) => receiver?.$?.['android:name'] !== LEGACY_WIDGET_PROVIDER_NAME,
  );
  mainApplication.service = mainApplication.service ?? [];
  mainApplication.activity = mainApplication.activity ?? [];

  const existing = mainApplication.receiver.find(
    (receiver) => receiver?.$?.['android:name'] === WIDGET_PROVIDER_NAME,
  );
  const receiverConfig = {
    $: {
      'android:name': WIDGET_PROVIDER_NAME,
      'android:exported': 'true',
      'android:label': 'DROME Next Action',
    },
    'intent-filter': [
      {
        action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }],
      },
    ],
    'meta-data': [
      {
        $: {
          'android:name': 'android.appwidget.provider',
          'android:resource': WIDGET_PROVIDER_RESOURCE,
        },
      },
    ],
  };

  if (existing) {
    Object.assign(existing, receiverConfig);
  } else {
    mainApplication.receiver.push(receiverConfig);
  }

  const existingActionReceiver = mainApplication.receiver.find(
    (receiver) => receiver?.$?.['android:name'] === WIDGET_ACTION_RECEIVER_NAME,
  );
  const actionReceiverConfig = {
    $: {
      'android:name': WIDGET_ACTION_RECEIVER_NAME,
      'android:exported': 'false',
    },
  };
  if (existingActionReceiver) {
    Object.assign(existingActionReceiver, actionReceiverConfig);
  } else {
    mainApplication.receiver.push(actionReceiverConfig);
  }

  const existingActionService = mainApplication.service.find(
    (service) => service?.$?.['android:name'] === WIDGET_ACTION_SERVICE_NAME,
  );
  const actionServiceConfig = {
    $: {
      'android:name': WIDGET_ACTION_SERVICE_NAME,
      'android:exported': 'false',
    },
  };
  if (existingActionService) {
    Object.assign(existingActionService, actionServiceConfig);
  } else {
    mainApplication.service.push(actionServiceConfig);
  }

  const existingActionActivity = mainApplication.activity.find(
    (activity) => activity?.$?.['android:name'] === WIDGET_ACTION_ACTIVITY_NAME,
  );
  const actionActivityConfig = {
    $: {
      'android:name': WIDGET_ACTION_ACTIVITY_NAME,
      'android:exported': 'false',
      'android:excludeFromRecents': 'true',
      'android:finishOnTaskLaunch': 'true',
      'android:noHistory': 'true',
      'android:theme': '@android:style/Theme.NoDisplay',
    },
  };
  if (existingActionActivity) {
    Object.assign(existingActionActivity, actionActivityConfig);
  } else {
    mainApplication.activity.push(actionActivityConfig);
  }

  return androidManifest;
}

function addWidgetSnapshotPackage(contents, language) {
  if (contents.includes('DromeWidgetSnapshotPackage')) {
    return contents;
  }

  if (language === 'kt') {
    if (contents.includes('PackageList(this).packages.apply {')) {
      return contents.replace(
        /(PackageList\(this\)\.packages\.apply\s*\{\n)/,
        '$1              add(DromeWidgetSnapshotPackage())\n',
      );
    }

    return contents.replace(
      /(\s*)return packages/g,
      '$1packages.add(DromeWidgetSnapshotPackage())\n$1return packages',
    );
  }

  return contents.replace(
    /(\s*)return packages;/g,
    '$1packages.add(new DromeWidgetSnapshotPackage());\n$1return packages;',
  );
}

const withAndroidQuickCaptureWidget = (config) => {
  config = withAndroidManifest(config, (manifestConfig) => {
    manifestConfig.modResults = ensureWidgetManifestEntries(manifestConfig.modResults);
    return manifestConfig;
  });

  config = withMainApplication(config, (mainApplicationConfig) => {
    mainApplicationConfig.modResults.contents = addWidgetSnapshotPackage(
      mainApplicationConfig.modResults.contents,
      mainApplicationConfig.modResults.language,
    );
    return mainApplicationConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packageName = modConfig.android?.package;
      if (!packageName) {
        throw new Error('Android package is required for DROME widget.');
      }

      const projectRoot = modConfig.modRequest.platformProjectRoot;
      const packagePath = packageName.split('.').join(path.sep);
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeExecutionWidgetProvider.java'),
        getWidgetProviderJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeWidgetSnapshotStore.java'),
        getWidgetSnapshotStoreJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeWidgetActionReceiver.java'),
        getWidgetActionReceiverJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeWidgetActionService.java'),
        getWidgetActionServiceJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeWidgetActionActivity.java'),
        getWidgetActionActivityJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeWidgetSnapshotModule.java'),
        getWidgetSnapshotModuleJava(packageName),
      );
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeWidgetSnapshotPackage.java'),
        getWidgetSnapshotPackageJava(packageName),
      );
      writeFile(path.join(projectRoot, 'app/src/main/res/layout/drome_execution_widget.xml'), widgetLayoutXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/xml/drome_execution_widget_info.xml'), widgetInfoXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/drawable/drome_widget_background.xml'), widgetBackgroundXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/drawable/drome_widget_progress.xml'), widgetProgressXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/drawable/drome_widget_primary_button.xml'), widgetPrimaryButtonXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/drawable/drome_widget_secondary_button.xml'), widgetSecondaryButtonXml);

      return modConfig;
    },
  ]);

  return config;
};

module.exports = createRunOncePlugin(
  withAndroidQuickCaptureWidget,
  'with-android-execution-widget',
  '2.3.0',
);
