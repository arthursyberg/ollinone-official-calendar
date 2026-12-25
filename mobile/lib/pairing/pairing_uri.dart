const String calendarAppId = 'fyi.ollinone.calendar';
const String phoneClientId = 'phone:fyi.ollinone.calendar';
const String phoneRedirectUri = 'fyi.ollinone.calendar.mobile:/signed-in';
const String phoneRedirectScheme = 'fyi.ollinone.calendar.mobile';

class PairingUrlResult {
  const PairingUrlResult.ok(Uri this.hubUrl) : error = null;
  const PairingUrlResult.err(String this.error) : hubUrl = null;

  final Uri? hubUrl;
  final String? error;

  bool get isOk => hubUrl != null;
}

/// Validates an in-app scanned `ollinone://pair?hub=...&app=fyi.ollinone.calendar` QR code.
PairingUrlResult parsePairingQr(String raw) {
  final trimmed = raw.trim();
  final uri = Uri.tryParse(trimmed);
  if (uri == null || uri.scheme != 'ollinone' || uri.host != 'pair') {
    return const PairingUrlResult.err(
      'That QR code is not an OllinOne pairing code.',
    );
  }

  final app = uri.queryParameters['app'];
  if (app == null || app.isEmpty) {
    return const PairingUrlResult.err(
      'This pairing QR code does not specify an app.',
    );
  }
  if (app != calendarAppId) {
    return const PairingUrlResult.err(
      'This QR code is for another app, not Calendar.',
    );
  }

  final hubRaw = uri.queryParameters['hub'];
  if (hubRaw == null || hubRaw.trim().isEmpty) {
    return const PairingUrlResult.err(
      'This pairing QR code is missing the Hub address.',
    );
  }

  return parseManualHubUrl(hubRaw);
}

/// Validates and normalizes a Hub URL entered manually or extracted from a QR code.
PairingUrlResult parseManualHubUrl(String raw) {
  var trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.contains(RegExp(r'\s'))) {
    return const PairingUrlResult.err('Enter a valid Hub address.');
  }

  if (!trimmed.contains('://')) {
    trimmed = 'https://$trimmed';
  }

  final uri = Uri.tryParse(trimmed);
  if (uri == null ||
      (uri.scheme != 'https' && uri.scheme != 'http') ||
      uri.host.isEmpty) {
    return const PairingUrlResult.err(
      'Enter an http:// or https:// Hub address.',
    );
  }

  // Strip trailing slash and any query/fragment so `<hub>/oidc` is clean.
  final normalized = Uri(
    scheme: uri.scheme,
    host: uri.host,
    port: uri.hasPort ? uri.port : null,
    path: uri.path.endsWith('/') && uri.path.length > 1
        ? uri.path.substring(0, uri.path.length - 1)
        : (uri.path == '/' ? '' : uri.path),
  );
  return PairingUrlResult.ok(normalized);
}
