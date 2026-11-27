import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:songs/brand.dart';
import 'package:songs/data.dart';
import 'package:songs/song_reading.dart';
import 'package:songs/text_colors.dart';
import 'package:songs/ui_settings.dart';

class DisplayStore implements UiSettingsStore, ThemeSettingsStore {
  String? theme;
  double? scale;
  @override
  Future<String?> readTheme() async => theme;
  @override
  Future<void> writeTheme(String value) async {
    theme = value;
  }

  @override
  Future<double?> readScale() async => scale;
  @override
  Future<void> writeScale(double value) async {
    scale = value;
  }
}

void main() {
  test(
    'saved theme restores independently of access keys and interface scale',
    () async {
      final store = DisplayStore()
        ..theme = 'dark'
        ..scale = 1.3;
      final controller = UiSettingsController(store);
      await controller.load();
      expect(controller.themeMode, ThemeMode.dark);
      expect(controller.scale, 1.3);
      await controller.setTheme(ThemeMode.light);
      final restored = UiSettingsController(store);
      await restored.load();
      expect(restored.themeMode, ThemeMode.light);
      expect(restored.scale, 1.3);
      controller.dispose();
      restored.dispose();
    },
  );
  test('all letter/marker pairs maintain readable contrast without changing saved colors', () {
    expect(textColorChoices.length, 12);
    expect(markerColorChoices.length, 12);
    for (final ink in textColorChoices.values) {
      for (final background in [
        '#fdfafd',
        '#2e2838',
        ...markerColorChoices.values,
      ]) {
        final bg = hexColor(background);
        expect(
          textContrast(readableTextColor(hexColor(ink), bg), bg),
          greaterThanOrEqualTo(4.5),
        );
      }
    }
  });
  for (final brightness in Brightness.values) {
    testWidgets(
      'original/translation/beside work on a narrow phone in $brightness',
      (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await tester.pumpWidget(
          MaterialApp(
            theme: gardenTheme(brightness),
            home: Scaffold(
              body: SingleChildScrollView(
                child: SongReadingPane(
                  song: const Song(
                    key: 'example',
                    title: 'Пример',
                    variants: [],
                    meta: {'translation': 'Переведённая строка'},
                  ),
                  text: 'Оригинальная строка',
                  onSeek: (_, _) {},
                ),
              ),
            ),
          ),
        );
        expect(find.text('Оригинальная строка'), findsOneWidget);
        expect(find.text('Переведённая строка'), findsNothing);
        await tester.tap(find.widgetWithText(ChoiceChip, 'Рядом'));
        await tester.pumpAndSettle();
        expect(find.text('Оригинальная строка'), findsOneWidget);
        expect(find.text('Переведённая строка'), findsOneWidget);
        final left = tester.getTopLeft(find.text('Оригинальная строка'));
        final right = tester.getTopLeft(find.text('Переведённая строка'));
        expect(left.dx, lessThan(right.dx));
        expect((left.dy - right.dy).abs(), lessThan(3));
        await tester.tap(find.widgetWithText(ChoiceChip, 'Перевод'));
        await tester.pumpAndSettle();
        expect(find.text('Оригинальная строка'), findsNothing);
        expect(find.text('Переведённая строка'), findsOneWidget);
        expect(tester.takeException(), isNull);
      },
    );
  }
  testWidgets(
    'impulse reminds of a noun, validates length and saves two words',
    (tester) async {
      String? saved;
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => showDialog(
                  context: context,
                  builder: (_) => ImpulseEditor(
                    initial: '',
                    save: (value) async {
                      saved = value;
                    },
                  ),
                ),
                child: const Text('Вписать'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Вписать'));
      await tester.pumpAndSettle();
      expect(find.text(impulseHint), findsOneWidget);
      await tester.enterText(
        find.byType(TextField),
        'слишком много разных слов',
      );
      await tester.tap(find.text('Сохранить'));
      await tester.pumpAndSettle();
      expect(saved, isNull);
      await tester.enterText(find.byType(TextField), '  Тихая   радость  ');
      await tester.tap(find.text('Сохранить'));
      await tester.pumpAndSettle();
      expect(saved, 'Тихая радость');
    },
  );
}
