import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:ollinone_calendar/app.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('Pairing flow: QR validation, Hub confirmation, sign-in, and disconnect', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final themeController = ThemeController(prefs);
    final tokenStore = MemoryTokenStore();
    var revoked = false;

    final mockHttp = MockClient((request) async {
      final url = request.url.toString();
      if (url ==
          'https://hub.example.com/oidc/.well-known/openid-configuration') {
        return http.Response(
          jsonEncode({
            'issuer': 'https://hub.example.com/oidc',
            'authorization_endpoint': 'https://hub.example.com/oidc/auth',
            'token_endpoint': 'https://hub.example.com/oidc/token',
            'revocation_endpoint': 'https://hub.example.com/oidc/revoke',
          }),
          200,
        );
      }
      if (url == 'https://hub.example.com/oidc/token') {
        return http.Response(
          jsonEncode({
            'access_token': 'access-1',
            'refresh_token': 'refresh-1',
            'expires_in': 900,
            'app_url': 'https://calendar.hub.example.com',
            'user': {'sub': 'user-ana', 'name': 'Ana'},
          }),
          200,
        );
      }
      if (url == 'https://hub.example.com/oidc/revoke') {
        revoked = true;
        return http.Response('', 200);
      }
      return http.Response('not found', 404);
    });

    final oidcClient = OidcClient(
      httpClient: mockHttp,
      tokenStore: tokenStore,
      webAuthLauncher: (authUrl, callbackScheme) async {
        final state = authUrl.queryParameters['state'];
        return Uri.parse(
          '$callbackScheme:/signed-in?code=test-code&state=$state',
        );
      },
    );

    String nextQrResult =
        'ollinone://pair?hub=https://hub.example.com&app=fyi.ollinone.notes';

    await tester.pumpWidget(
      OllinOneCalendarApp(
        themeController: themeController,
        tokenStore: tokenStore,
        oidcClient: oidcClient,
        deviceName: 'Test Phone',
        qrScannerBuilder: (context, onScanned) {
          return Scaffold(
            body: Center(
              child: FilledButton(
                onPressed: () => onScanned(nextQrResult),
                child: const Text('Simulate QR Scan'),
              ),
            ),
          );
        },
      ),
    );
    await tester.pumpAndSettle();

    // 1. Starts on Cover-styled Pairing screen.
    expect(find.text('OllinOne Calendar'), findsOneWidget);
    final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).first);
    expect(scaffold.backgroundColor, const Color(0xFF141A45));

    // 2. Scanning a QR code for another app shows an error.
    await tester.tap(find.text('Scan QR code'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Simulate QR Scan'));
    await tester.pumpAndSettle();
    expect(find.textContaining('not Calendar'), findsOneWidget);

    // 3. Entering manual Hub URL shows Hub confirmation before sign-in.
    await tester.enterText(find.byType(TextField), 'hub.example.com');
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();
    expect(find.text('https://hub.example.com'), findsOneWidget);
    expect(find.text('Sign in on Hub'), findsOneWidget);

    // 4. Tapping Sign in on Hub completes PKCE and lands on HomeShell;
    //    opening the Cover drawer shows user info and Settings; opening Settings
    //    shows appUrl and Disconnect.
    await tester.tap(find.text('Sign in on Hub'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.menu));
    await tester.pumpAndSettle();
    expect(find.text('Ana'), findsOneWidget);
    expect(find.text('Settings'), findsOneWidget);
    await tester.tap(find.text('Settings'));
    await tester.pumpAndSettle();
    expect(find.text('https://calendar.hub.example.com'), findsOneWidget);
    expect(find.text('Disconnect'), findsOneWidget);

    // 5. Tapping Disconnect revokes refresh token, clears storage, and informs user
    //    that the phone's browser remains signed in to the Hub.
    await tester.tap(find.text('Disconnect'));
    await tester.pumpAndSettle();
    expect(revoked, isTrue);
    expect(await tokenStore.read(), isNull);
    expect(
      find.textContaining("browser remains signed in to the Hub"),
      findsOneWidget,
    );
    expect(find.text('Sign in on Hub'), findsNothing);
    expect(find.text('Scan QR code'), findsOneWidget);
  });
}
