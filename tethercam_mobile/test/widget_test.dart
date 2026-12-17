import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tethercam_mobile/main.dart';

void main() {
  testWidgets('TetherCamApp renders the splash branding on boot', (tester) async {
    await tester.pumpWidget(const TetherCamApp());

    expect(find.byType(TetherCamSplash), findsOneWidget);
    // The splash shows the TetherCam logo asset.
    final image = tester.widget<Image>(find.byType(Image));
    expect(image.image, isA<AssetImage>());
    expect((image.image as AssetImage).assetName, 'assets/branding/tethercam-logo-bg.png');

    // Dispose the widget tree before the splash navigation timer fires so the
    // discovery page (which opens sockets/timers) is never started. The splash
    // cancels its own timer in dispose(), so no timers remain pending.
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });
}
