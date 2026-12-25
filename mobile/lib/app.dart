import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:http/http.dart' as http;
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/pairing_screen.dart';
import 'package:ollinone_calendar/pairing/qr_scanner_page.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/shell/home_shell.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';

class OllinOneCalendarApp extends StatefulWidget {
  OllinOneCalendarApp({
    super.key,
    required this.themeController,
    TokenStore? tokenStore,
    OidcClient? oidcClient,
    String? deviceName,
    this.qrScannerBuilder,
  })  : tokenStore = tokenStore ?? SecureTokenStore(),
        oidcClient = oidcClient ??
            OidcClient(
              httpClient: http.Client(),
              tokenStore: tokenStore ?? SecureTokenStore(),
            ),
        deviceName = deviceName ?? _defaultDeviceName();

  final ThemeController themeController;
  final TokenStore tokenStore;
  final OidcClient oidcClient;
  final String deviceName;
  final QrScannerBuilder? qrScannerBuilder;

  static String _defaultDeviceName() {
    if (kIsWeb) return 'Web';
    if (Platform.isIOS) return 'iPhone';
    if (Platform.isAndroid) return 'Android';
    return 'Mobile';
  }

  @override
  State<OllinOneCalendarApp> createState() => _OllinOneCalendarAppState();
}

class _OllinOneCalendarAppState extends State<OllinOneCalendarApp> {
  PairingSession? _session;
  bool _loading = true;
  String? _disconnectNotice;

  @override
  void initState() {
    super.initState();
    _loadSession();
  }

  Future<void> _loadSession() async {
    final stored = await widget.tokenStore.read();
    if (!mounted) return;
    setState(() {
      _session = stored;
      _loading = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.themeController,
      builder: (context, _) {
        return MaterialApp(
          title: 'OllinOne Calendar',
          debugShowCheckedModeBanner: false,
          themeMode: widget.themeController.mode,
          theme: StudioPaperTheme.themeData(Brightness.light),
          darkTheme: StudioPaperTheme.themeData(Brightness.dark),
          home: _loading
              ? const Scaffold(body: Center(child: CircularProgressIndicator()))
              : (_session != null
                  ? HomeShell(
                      session: _session!,
                      oidcClient: widget.oidcClient,
                      themeController: widget.themeController,
                      onSessionUpdated: (updated) {
                        setState(() {
                          _session = updated;
                        });
                      },
                      onDisconnected: (notice) {
                        setState(() {
                          _session = null;
                          _disconnectNotice = notice;
                        });
                      },
                    )
                  : PairingScreen(
                      oidcClient: widget.oidcClient,
                      deviceName: widget.deviceName,
                      initialNotice: _disconnectNotice,
                      qrScannerBuilder: widget.qrScannerBuilder,
                      onPaired: (session) {
                        setState(() {
                          _session = session;
                          _disconnectNotice = null;
                        });
                      },
                    )),
        );
      },
    );
  }
}
