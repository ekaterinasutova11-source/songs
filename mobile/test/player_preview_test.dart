import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:songs/player.dart';
import 'package:songs/brand.dart';

import 'release_05_test.dart' show PreviewPlayer;

void main() {
  testWidgets(
    'expanded player preview uses synthetic material and local fonts',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      for (final font in {
        'Manrope': 'assets/fonts/a13d9b41b0a471ce58f0.ttf',
        'Lora': 'assets/fonts/lora-variable.ttf',
        'MaterialIcons': 'fonts/MaterialIcons-Regular.otf',
      }.entries) {
        await (FontLoader(
          font.key,
        )..addFont(rootBundle.load(font.value))).load();
      }
      final player = PreviewPlayer()..expand();
      await tester.pumpWidget(
        RepaintBoundary(
          key: const ValueKey('player-screenshot'),
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: gardenTheme(Brightness.light),
            home: Scaffold(
              body: SafeArea(
                child: SingleChildScrollView(
                  child: SongsPlayer(
                    controller: player,
                    onPitch: () {},
                    onReturnToSong: () {},
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final boundary = tester.renderObject<RenderRepaintBoundary>(
        find.byKey(const ValueKey('player-screenshot')),
      );
      await tester.runAsync(() async {
        final picture = await boundary.toImage(pixelRatio: 2);
        final bytes = await picture.toByteData(format: ui.ImageByteFormat.png);
        await File('../outputs/mobile-player-05.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        picture.dispose();
      });
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );
}
