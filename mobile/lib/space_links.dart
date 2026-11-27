import 'package:flutter/services.dart';

class SpaceLinks {
  SpaceLinks._() {
    channel.setMethodCallHandler((call) async {
      if (call.method == 'link' && call.arguments is String) {
        await onLink?.call(call.arguments as String);
      }
    });
  }
  static final instance = SpaceLinks._();
  static const channel = MethodChannel('songs/links');
  Future<void> Function(String)? onLink;
  Future<String?> initialLink() => channel.invokeMethod<String>('initialLink');
  Future<void> openBrowser(String url) =>
      channel.invokeMethod<void>('openBrowser', url);
  int _secureScreens = 0;
  Future<void> secureScreen(bool enabled) {
    _secureScreens = (_secureScreens + (enabled ? 1 : -1)).clamp(0, 1000);
    return channel.invokeMethod<void>('secureScreen', _secureScreens > 0);
  }

  Future<void> share(String link, String title) async {
    try {
      await channel.invokeMethod<void>('share', {'link': link, 'title': title});
    } on MissingPluginException {
      await Clipboard.setData(ClipboardData(text: link));
    }
  }
}
