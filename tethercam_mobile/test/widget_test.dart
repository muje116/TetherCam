import 'package:flutter_test/flutter_test.dart';
import 'package:tethercam_mobile/main.dart';

void main() {
  testWidgets('TetherCamApp boots and shows the splash branding', (tester) async {
    await tester.pumpWidget(const TetherCamApp());

    expect(find.byType(TetherCamSplash), findsOneWidget);
    expect(find.image(const AssetImage('assets/branding/tethercam-logo-bg.png')), findsOneWidget);

    // Let the splash timer fire; the discovery page should replace it before
    // the test's batched timers are flushed.
    await tester.pump(const Duration(milliseconds: 1500));
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byType(TetherCamSplash), findsNothing);
  });
}
