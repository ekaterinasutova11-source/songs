import 'dart:async';

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'garden_select.dart';

abstract interface class UiSettingsStore {
  Future<double?> readScale();
  Future<void> writeScale(double scale);
}

abstract interface class ThemeSettingsStore {
  Future<String?> readTheme();
  Future<void> writeTheme(String value);
}

/// Separate from the personal access key: logging out keeps display preferences.
class SecureUiSettingsStore implements UiSettingsStore, ThemeSettingsStore {
  static const _storage = FlutterSecureStorage();
  static const _key = 'songs.ui.scale.v1';
  @override
  Future<String?> readTheme() => _storage.read(key: 'songs.ui.theme.v1');
  @override
  Future<void> writeTheme(String value) =>
      _storage.write(key: 'songs.ui.theme.v1', value: value);
  @override
  Future<double?> readScale() async =>
      double.tryParse(await _storage.read(key: _key) ?? '');
  @override
  Future<void> writeScale(double scale) =>
      _storage.write(key: _key, value: scale.toString());
}

class UiSettingsController extends ChangeNotifier {
  UiSettingsController(this.store);
  final UiSettingsStore store;
  static const minScale = .85;
  static const maxScale = 1.5;
  static const options = [.85, 1.0, 1.15, 1.3, 1.5];
  double _scale = 1;
  double get scale => _scale;
  ThemeMode _themeMode = ThemeMode.system;
  ThemeMode get themeMode => _themeMode;
  int _themeRevision = 0;
  int _revision = 0;
  bool _disposed = false;
  Future<void> _writes = Future.value();

  Future<void> load() async {
    final revision = _revision;
    final themeRevision = _themeRevision;
    if (store is ThemeSettingsStore) {
      try {
        final saved = await (store as ThemeSettingsStore).readTheme();
        if (!_disposed && themeRevision == _themeRevision) {
          _themeMode =
              ThemeMode.values
                  .where((value) => value.name == saved)
                  .firstOrNull ??
              ThemeMode.system;
          notifyListeners();
        }
      } catch (_) {}
    }
    try {
      final saved = await store.readScale();
      if (!_disposed &&
          revision == _revision &&
          saved != null &&
          saved.isFinite) {
        _scale = saved.clamp(minScale, maxScale);
        notifyListeners();
      }
    } catch (_) {
      // Display storage cannot block access to lessons.
    }
  }

  Future<void> setScale(double value) {
    if (_disposed || !value.isFinite) return Future.value();
    _revision++;
    _scale = value.clamp(minScale, maxScale);
    notifyListeners();
    final saved = _scale;
    final next = _writes.then((_) => store.writeScale(saved));
    _writes = next.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return next;
  }

  Future<void> setTheme(ThemeMode value) async {
    if (_disposed) return;
    _themeRevision++;
    _themeMode = value;
    notifyListeners();
    if (store is ThemeSettingsStore) {
      final next = _writes.then(
        (_) => (store as ThemeSettingsStore).writeTheme(value.name),
      );
      _writes = next.then<void>((_) {}, onError: (Object _, StackTrace _) {});
      await next;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

/// Sun and moon trade the foreground; long press retains the system-theme choice.
class EclipseThemeButton extends StatefulWidget {
  const EclipseThemeButton({super.key});
  @override
  State<EclipseThemeButton> createState() => _EclipseThemeButtonState();
}

class _EclipseThemeButtonState extends State<EclipseThemeButton>
    with SingleTickerProviderStateMixin {
  late final AnimationController orbit = AnimationController.unbounded(
    vsync: this,
  );
  double? destination;
  bool _dark(UiSettingsController controller) => switch (controller.themeMode) {
    ThemeMode.dark => true,
    ThemeMode.light => false,
    ThemeMode.system =>
      MediaQuery.platformBrightnessOf(context) == Brightness.dark,
  };
  void _advance() {
    destination = destination! + 1;
    if (MediaQuery.disableAnimationsOf(context)) {
      orbit.value = destination!;
    } else {
      orbit.animateTo(
        destination!,
        duration: const Duration(milliseconds: 650),
        curve: Curves.easeInOutCubic,
      );
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final desired = _dark(UiSettingsScope.of(context));
    if (destination == null) {
      destination = desired ? 1 : 0;
      orbit.value = destination!;
    } else if (destination!.round().isOdd != desired) {
      _advance();
    }
  }

  @override
  void dispose() {
    orbit.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = UiSettingsScope.of(context);
    final dark = _dark(controller);
    final colors = Theme.of(context).colorScheme;
    return GestureDetector(
      onLongPress: () => showThemeSettings(context),
      child: IconButton(
        tooltip: dark ? 'Включить светлую тему' : 'Включить тёмную тему',
        onPressed: () async {
          _advance();
          try {
            await controller.setTheme(
              destination!.round().isOdd ? ThemeMode.dark : ThemeMode.light,
            );
          } catch (_) {
            if (context.mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(
                  content: Text(
                    'Тема изменена, но сохранить настройку не удалось.',
                  ),
                ),
              );
            }
          }
        },
        icon: AnimatedBuilder(
          animation: orbit,
          builder: (context, _) => CustomPaint(
            key: const ValueKey('eclipse-scene'),
            size: const Size(32, 32),
            painter: EclipseThemePainter(
              progress: orbit.value,
              activeColor: colors.primary,
              backColor: colors.onSurfaceVariant,
            ),
          ),
        ),
      ),
    );
  }
}

/// SVG-equivalent vector scene. The overlap is cut out of an isolated layer;
/// no white, surface-colored or other background disk is ever painted.
class EclipseThemePainter extends CustomPainter {
  const EclipseThemePainter({
    required this.progress,
    required this.activeColor,
    required this.backColor,
  });
  final double progress;
  final Color activeColor, backColor;
  double _lerp(double a, double b, double t) => a + (b - a) * t;
  void _glyph(
    Canvas canvas, {
    required bool sun,
    required Offset center,
    required double scale,
    required Color color,
    required double opacity,
  }) {
    final factor = scale * 28 / 32;
    canvas.save();
    canvas.translate(center.dx - 16 * factor, center.dy - 16 * factor);
    canvas.scale(factor);
    final paint = Paint()..color = color.withValues(alpha: color.a * opacity);
    if (sun) {
      paint
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.25
        ..strokeCap = StrokeCap.round;
      canvas.drawCircle(const Offset(16, 16), 6.5, paint);
      for (var i = 0; i < 8; i++) {
        final angle = i * math.pi / 4;
        canvas.drawLine(
          Offset(16 + math.cos(angle) * 9.5, 16 + math.sin(angle) * 9.5),
          Offset(16 + math.cos(angle) * 12.5, 16 + math.sin(angle) * 12.5),
          paint,
        );
      }
    } else {
      final outer = Path()
        ..addOval(Rect.fromCircle(center: const Offset(20, 16), radius: 13));
      final inner = Path()
        ..addOval(Rect.fromCircle(center: const Offset(26, 16), radius: 13));
      canvas.drawPath(
        Path.combine(PathOperation.difference, outer, inner),
        paint,
      );
    }
    canvas.restore();
  }

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 32, size.height / 32);
    final p = (1 - math.cos(math.pi * progress)) / 2;
    // Opposite points on one ellipse: symbols orbit rather than cross on a line.
    final angle = math.pi * progress;
    final orbit = Offset(
      -7 * math.cos(angle) + 3 * math.sin(angle),
      -4.5 * math.cos(angle) - 6 * math.sin(angle),
    );
    final sunCenter = const Offset(19, 18.5) + orbit;
    final moonCenter = const Offset(19, 18.5) - orbit;
    final sunScale = _lerp(1.08, .95, p), moonScale = _lerp(.95, 1.08, p);
    final sunOpacity = _lerp(1, .72, p), moonOpacity = _lerp(.72, 1, p);
    final sunFront = p < .5;
    canvas.saveLayer(const Rect.fromLTWH(-8, -8, 48, 48), Paint());
    _glyph(
      canvas,
      sun: !sunFront,
      center: sunFront ? moonCenter : sunCenter,
      scale: sunFront ? moonScale : sunScale,
      color: backColor,
      opacity: sunFront ? moonOpacity : sunOpacity,
    );
    canvas.drawCircle(
      sunFront ? sunCenter : moonCenter,
      14 * (sunFront ? sunScale : moonScale),
      Paint()..blendMode = BlendMode.clear,
    );
    canvas.restore();
    _glyph(
      canvas,
      sun: sunFront,
      center: sunFront ? sunCenter : moonCenter,
      scale: sunFront ? sunScale : moonScale,
      color: activeColor,
      opacity: sunFront ? sunOpacity : moonOpacity,
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(EclipseThemePainter old) =>
      old.progress != progress ||
      old.activeColor != activeColor ||
      old.backColor != backColor;
}

Future<void> showThemeSettings(BuildContext context) {
  final controller = UiSettingsScope.of(context);
  return showDialog<void>(
    context: context,
    builder: (dialogContext) => ListenableBuilder(
      listenable: controller,
      builder: (context, _) => AlertDialog(
        title: const Text('Тема оформления'),
        scrollable: true,
        content: Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final mode in ThemeMode.values)
              ChoiceChip(
                label: Text(switch (mode) {
                  ThemeMode.system => 'Системная',
                  ThemeMode.light => 'Светлая',
                  ThemeMode.dark => 'Тёмная',
                }),
                selected: controller.themeMode == mode,
                onSelected: (_) async {
                  try {
                    await controller.setTheme(mode);
                  } catch (_) {
                    if (dialogContext.mounted) {
                      ScaffoldMessenger.of(dialogContext).showSnackBar(
                        const SnackBar(
                          content: Text(
                            'Тема изменена, но сохранить настройку не удалось.',
                          ),
                        ),
                      );
                    }
                  }
                },
              ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('Готово'),
          ),
        ],
      ),
    ),
  );
}

class UiSettingsScope extends InheritedNotifier<UiSettingsController> {
  const UiSettingsScope({
    super.key,
    required UiSettingsController controller,
    required super.child,
  }) : super(notifier: controller);
  static UiSettingsController of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<UiSettingsScope>()!.notifier!;
}

/// Scale layout, icons and touch targets together. System TextScaler is retained,
/// including nonlinear accessibility scaling. Insets are converted to the same
/// logical viewport so safe areas and the keyboard keep their physical size.
class ScaledInterface extends StatelessWidget {
  const ScaledInterface({super.key, required this.scale, required this.child});
  final double scale;
  final Widget child;
  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final data = MediaQuery.of(context);
      final size = Size(
        constraints.maxWidth / scale,
        constraints.maxHeight / scale,
      );
      return SizedBox.expand(
        child: FittedBox(
          fit: BoxFit.fill,
          alignment: Alignment.topLeft,
          child: SizedBox(
            width: size.width,
            height: size.height,
            child: MediaQuery(
              data: data.copyWith(
                size: size,
                padding: data.padding / scale,
                viewPadding: data.viewPadding / scale,
                viewInsets: data.viewInsets / scale,
                systemGestureInsets: data.systemGestureInsets / scale,
              ),
              child: child,
            ),
          ),
        ),
      );
    },
  );
}

Future<void> showDisplaySettings(BuildContext context) {
  final controller = UiSettingsScope.of(context);
  return showDialog<void>(
    context: context,
    builder: (dialogContext) => ListenableBuilder(
      listenable: controller,
      builder: (context, _) => AlertDialog(
        title: const Text('Размер интерфейса'),
        scrollable: true,
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Меняется размер всего приложения: текста, кнопок и карточек. '
              'Системный размер текста также учитывается.',
            ),
            const SizedBox(height: 20),
            Center(
              child: SizedBox(
                width: 180,
                child: GardenSelect<double>(
                  key: ValueKey('display-scale-${controller.scale}'),
                  initialValue:
                      UiSettingsController.options.contains(controller.scale)
                      ? controller.scale
                      : null,
                  decoration: const InputDecoration(labelText: 'Масштаб'),
                  items: [
                    for (final scale in UiSettingsController.options)
                      DropdownMenuItem(
                        value: scale,
                        child: Text('${(scale * 100).round()}%'),
                      ),
                  ],
                  onChanged: (value) async {
                    if (value == null) return;
                    try {
                      await controller.setScale(value);
                    } catch (_) {
                      if (dialogContext.mounted) {
                        ScaffoldMessenger.of(dialogContext).showSnackBar(
                          const SnackBar(
                            content: Text(
                              'Размер изменён, но сохранить настройку не удалось.',
                            ),
                          ),
                        );
                      }
                    }
                  },
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () async {
              try {
                await controller.setScale(1);
              } catch (_) {
                if (dialogContext.mounted) {
                  ScaffoldMessenger.of(dialogContext).showSnackBar(
                    const SnackBar(
                      content: Text('Сохранить настройку не удалось.'),
                    ),
                  );
                }
              }
            },
            child: const Text('Сбросить до 100%'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('Готово'),
          ),
        ],
      ),
    ),
  );
}
