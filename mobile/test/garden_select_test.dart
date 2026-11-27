import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:songs/brand.dart';
import 'package:songs/garden_select.dart';

void main() {
  for (final brightness in Brightness.values) {
    for (final scale in [1.0, 1.5]) {
      testWidgets('menu separates wrapped options $brightness $scale', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(320, 640);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        String selected = 'first';
        await tester.pumpWidget(
          MaterialApp(
            theme: gardenTheme(brightness),
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context)
                  .copyWith(textScaler: TextScaler.linear(scale)),
              child: child!,
            ),
            home: Scaffold(
              body: Padding(
                padding: const EdgeInsets.all(16),
                child: StatefulBuilder(
                  builder: (context, setState) => GardenSelect<String>(
                    key: ValueKey(selected),
                    initialValue: selected,
                    decoration: const InputDecoration(
                      labelText: 'Выбрать запись',
                    ),
                    items: const [
                      DropdownMenuItem(
                        value: 'first',
                        child: Text('Минус — исходная запись'),
                      ),
                      DropdownMenuItem(
                        value: 'long',
                        child: Text(
                          'Минус — медленная версия для разбора сложных музыкальных фраз',
                        ),
                      ),
                      DropdownMenuItem(
                        value: 'third',
                        child: Text('Плюс — с вокалом'),
                      ),
                    ],
                    onChanged: (value) => setState(() => selected = value!),
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.byType(DropdownButtonFormField<String>));
        await tester.pumpAndSettle();
        final first = tester.getRect(
          find
              .descendant(
                of: find.byKey(const ValueKey('garden-menu-item-first')).last,
                matching: find.byType(DecoratedBox),
              )
              .first,
        );
        final long = tester.getRect(
          find
              .descendant(
                of: find.byKey(const ValueKey('garden-menu-item-long')).last,
                matching: find.byType(DecoratedBox),
              )
              .first,
        );
        final third = tester.getRect(
          find
              .descendant(
                of: find.byKey(const ValueKey('garden-menu-item-third')).last,
                matching: find.byType(DecoratedBox),
              )
              .first,
        );
        expect(first.bottom + 7, lessThanOrEqualTo(long.top));
        expect(long.bottom + 7, lessThanOrEqualTo(third.top));
        expect(long.left, greaterThanOrEqualTo(0));
        expect(long.right, lessThanOrEqualTo(320));
        expect(tester.takeException(), isNull);
        await tester.tap(
          find
              .descendant(
                of: find.byKey(const ValueKey('garden-menu-item-long')).last,
                matching: find.byType(DecoratedBox),
              )
              .first,
        );
        await tester.pumpAndSettle();
        expect(selected, 'long');
        expect(tester.takeException(), isNull);
      });
    }
  }
}
