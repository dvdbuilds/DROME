const fs = require('fs');
const path = require('path');
const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withDangerousMod,
} = require('@expo/config-plugins');

const WIDGET_PROVIDER_NAME = '.DromeCaptureWidgetProvider';
const WIDGET_PROVIDER_RESOURCE = '@xml/drome_capture_widget_info';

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
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

public class DromeCaptureWidgetProvider extends AppWidgetProvider {
  private static final String QUICK_CAPTURE_URI = "drome://quick-capture";

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    for (int appWidgetId : appWidgetIds) {
      updateWidget(context, appWidgetManager, appWidgetId);
    }
  }

  private static void updateWidget(Context context, AppWidgetManager appWidgetManager, int appWidgetId) {
    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(QUICK_CAPTURE_URI));
    intent.setPackage(context.getPackageName());
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

    PendingIntent pendingIntent = PendingIntent.getActivity(
      context,
      appWidgetId,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
    );

    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.drome_capture_widget);
    views.setOnClickPendingIntent(R.id.drome_capture_widget_root, pendingIntent);
    views.setOnClickPendingIntent(R.id.drome_capture_widget_button, pendingIntent);

    // TODO: Future widget actions can deep link to capture-with-text, Brain Dump, next action, or Flow State.
    appWidgetManager.updateAppWidget(appWidgetId, views);
  }
}
`;
}

const widgetLayoutXml = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
  android:id="@+id/drome_capture_widget_root"
  android:layout_width="match_parent"
  android:layout_height="match_parent"
  android:background="@drawable/drome_widget_background"
  android:clickable="true"
  android:focusable="true"
  android:gravity="center"
  android:orientation="vertical"
  android:padding="14dp">

  <TextView
    android:layout_width="wrap_content"
    android:layout_height="wrap_content"
    android:text="DROME"
    android:textColor="#8EA6C9"
    android:textSize="11sp"
    android:textStyle="bold" />

  <TextView
    android:id="@+id/drome_capture_widget_button"
    android:layout_width="wrap_content"
    android:layout_height="wrap_content"
    android:layout_marginTop="4dp"
    android:text="Capture"
    android:textColor="#F4F7FF"
    android:textSize="18sp"
    android:textStyle="bold" />

  <TextView
    android:layout_width="wrap_content"
    android:layout_height="wrap_content"
    android:layout_marginTop="2dp"
    android:text="Add to DROME"
    android:textColor="#AAB6C7"
    android:textSize="12sp" />
</LinearLayout>
`;

const widgetInfoXml = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
  android:initialLayout="@layout/drome_capture_widget"
  android:minHeight="56dp"
  android:minWidth="110dp"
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

function ensureWidgetReceiver(androidManifest) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = mainApplication.receiver ?? [];

  const existing = mainApplication.receiver.find(
    (receiver) => receiver?.$?.['android:name'] === WIDGET_PROVIDER_NAME,
  );
  if (existing) {
    existing.$ = {
      ...existing.$,
      'android:exported': 'true',
      'android:label': 'DROME Capture',
    };
    existing['intent-filter'] = existing['intent-filter'] ?? [
      {
        action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }],
      },
    ];
    existing['meta-data'] = existing['meta-data'] ?? [
      {
        $: {
          'android:name': 'android.appwidget.provider',
          'android:resource': WIDGET_PROVIDER_RESOURCE,
        },
      },
    ];
    return androidManifest;
  }

  mainApplication.receiver.push({
    $: {
      'android:name': WIDGET_PROVIDER_NAME,
      'android:exported': 'true',
      'android:label': 'DROME Capture',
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
  });

  return androidManifest;
}

const withAndroidQuickCaptureWidget = (config) => {
  config = withAndroidManifest(config, (manifestConfig) => {
    manifestConfig.modResults = ensureWidgetReceiver(manifestConfig.modResults);
    return manifestConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packageName = modConfig.android?.package;
      if (!packageName) {
        throw new Error('Android package is required for DROME Capture widget.');
      }

      const projectRoot = modConfig.modRequest.platformProjectRoot;
      const packagePath = packageName.split('.').join(path.sep);
      writeFile(
        path.join(projectRoot, 'app/src/main/java', packagePath, 'DromeCaptureWidgetProvider.java'),
        getWidgetProviderJava(packageName),
      );
      writeFile(path.join(projectRoot, 'app/src/main/res/layout/drome_capture_widget.xml'), widgetLayoutXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/xml/drome_capture_widget_info.xml'), widgetInfoXml);
      writeFile(path.join(projectRoot, 'app/src/main/res/drawable/drome_widget_background.xml'), widgetBackgroundXml);

      return modConfig;
    },
  ]);

  return config;
};

module.exports = createRunOncePlugin(
  withAndroidQuickCaptureWidget,
  'with-android-quick-capture-widget',
  '1.0.0',
);
