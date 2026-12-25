import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/cache/read_cache.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/live/live_updates_client.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';
import 'package:ollinone_calendar/sheets/event_details_sheet.dart';
import 'package:ollinone_calendar/sheets/event_editor_sheet.dart';
import 'package:ollinone_calendar/sheets/tasks_sheet.dart';
import 'package:ollinone_calendar/shell/cover_panel.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';
import 'package:ollinone_calendar/theme/theme_controller.dart';
import 'package:ollinone_calendar/views/agenda_view.dart';
import 'package:ollinone_calendar/views/day_grid_view.dart';
import 'package:ollinone_calendar/views/month_view.dart';
import 'package:ollinone_calendar/views/year_view.dart';

enum CalendarViewMode {
  agenda('Agenda'),
  day('Day'),
  threeDay('3-Day'),
  week('Week'),
  month('Month'),
  year('Year');

  const CalendarViewMode(this.label);
  final String label;
}

class HomeShell extends StatefulWidget {
  const HomeShell({
    super.key,
    required this.session,
    required this.oidcClient,
    required this.themeController,
    required this.onSessionUpdated,
    required this.onDisconnected,
    this.apiClient,
    this.readCache,
    this.liveClientBuilder,
    this.initialDate,
  });

  final PairingSession session;
  final OidcClient oidcClient;
  final ThemeController themeController;
  final ValueChanged<PairingSession> onSessionUpdated;
  final ValueChanged<String> onDisconnected;
  final CalendarApiClient? apiClient;
  final ReadCache? readCache;
  final LiveUpdatesClient Function(VoidCallback onRefresh)? liveClientBuilder;
  final DateTime? initialDate;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  static const double _tabletBreakpoint = 900.0;

  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

  late final CalendarApiClient _api;
  late final ReadCache _readCache;
  late final LiveUpdatesClient _live;
  late DateTime _selectedDate;
  late DateTime _today;
  CalendarViewMode _view = CalendarViewMode.agenda;

  MeProfile? _me;
  String _timeZone = 'UTC';
  String? _userName;
  List<CalendarInfo> _calendars = const [];
  List<CalendarOccurrence> _occurrences = const [];
  List<CalendarTask> _tasks = const [];
  bool _loading = true;
  bool _isOffline = false;
  bool _busy = false;
  String? _error;
  CalendarViewMode? _lastEffectiveView;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _today = dateOnly(widget.initialDate ?? DateTime.now());
    _selectedDate = _today;
    _userName = widget.session.userName;
    _api = widget.apiClient ??
        CalendarApiClient(
          httpClient: widget.oidcClient.httpClient,
          oidcClient: widget.oidcClient,
          tokenStore: widget.oidcClient.tokenStore,
          onSessionRefreshed: widget.onSessionUpdated,
        );
    _readCache = widget.readCache ?? ReadCache(widget.themeController.prefs);
    _hydrateFromCache();

    _live = widget.liveClientBuilder?.call(_silentRefresh) ??
        LiveUpdatesClient(
          httpClient: widget.oidcClient.httpClient,
          oidcClient: widget.oidcClient,
          tokenStore: widget.oidcClient.tokenStore,
          onSessionRefreshed: widget.onSessionUpdated,
          onRefresh: _silentRefresh,
        );
    _live.start();
    _refreshAll(showSpinner: true);
  }

  String get _cacheKey => widget.session.userSub ?? widget.session.hubUrl;

  void _hydrateFromCache() {
    final snapshot = _readCache.read(cacheKey: _cacheKey);
    if (snapshot == null) return;
    _me = snapshot.me;
    if (snapshot.me != null) {
      _timeZone = snapshot.me!.timeZone;
      if (snapshot.me!.username.isNotEmpty) {
        _userName ??= snapshot.me!.username;
      }
    }
    _calendars = snapshot.calendars;
    _occurrences = snapshot.occurrences;
    _tasks = snapshot.tasks;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.detached ||
        state == AppLifecycleState.hidden) {
      unawaited(_live.pause());
    } else if (state == AppLifecycleState.resumed) {
      _live.resume();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(_live.dispose());
    super.dispose();
  }

  void _silentRefresh() {
    if (!mounted) return;
    unawaited(_refreshAll(showSpinner: false));
  }

  Future<void> _refreshAll({required bool showSpinner}) async {
    if (showSpinner) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }

    var anyConnectivityFailure = false;
    String? firstError;

    try {
      final me = await _api.getMe();
      _me = me;
      _timeZone = me.timeZone;
      if (me.username.isNotEmpty) {
        _userName ??= me.username;
      }
    } catch (err) {
      if (_isConnectivityError(err)) {
        anyConnectivityFailure = true;
      }
      firstError ??= err.toString();
    }

    try {
      final calendars = await _api.listCalendars();
      if (!mounted) return;
      _calendars = calendars;
    } catch (err) {
      if (_isConnectivityError(err)) {
        anyConnectivityFailure = true;
      }
      firstError ??= err.toString();
    }

    try {
      await _fetchOccurrences(view: _lastEffectiveView ?? _view);
    } catch (err) {
      if (_isConnectivityError(err)) {
        anyConnectivityFailure = true;
      }
      firstError ??= err.toString();
    }

    try {
      final tasks = await _api.listTasks();
      if (!mounted) return;
      _tasks = tasks;
    } catch (_) {
      // Tasks endpoint may be unavailable or offline; keep cached tasks.
    }

    if (firstError == null) {
      _error = null;
      await _writeCache();
    } else {
      _error = firstError;
    }

    if (mounted) {
      setState(() {
        _isOffline = anyConnectivityFailure;
        _loading = false;
      });
    }
  }

  bool _isConnectivityError(Object err) {
    if (err is CalendarApiException) {
      final code = err.statusCode;
      return code == null || code >= 502;
    }
    return true;
  }

  Future<void> _writeCache() {
    return _readCache.write(
      cacheKey: _cacheKey,
      snapshot: ReadCacheSnapshot(
        me: _me,
        calendars: _calendars,
        occurrences: _occurrences,
        tasks: _tasks,
      ),
    );
  }

  Future<void> _fetchOccurrences({required CalendarViewMode view}) async {
    final (start, end) = _rangeForView(view);
    final list = await _api.listOccurrences(
      start: start,
      end: end,
      timeZone: _timeZone,
    );
    if (!mounted) return;
    _occurrences = list;
  }

  Future<T?> _showPaperSheet<T>(WidgetBuilder builder) {
    final paper = StudioPaperTheme.of(context);
    return showModalBottomSheet<T>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(paper.rXl)),
      ),
      builder: builder,
    );
  }

  Future<void> _toggleTask(CalendarTask task) async {
    if (_isOffline) return;
    final next = !task.completed;
    final previous = _tasks;
    setState(() {
      _tasks = _tasks
          .map((t) => t.id == task.id ? t.copyWith(completed: next) : t)
          .toList();
    });
    try {
      final updated = await _api.updateTask(task.id, completed: next);
      if (!mounted) return;
      setState(() {
        _tasks = _tasks.map((t) => t.id == task.id ? updated : t).toList();
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _tasks = previous;
      });
    }
  }

  Future<void> _openTasksSheet(bool isTablet) async {
    if (!isTablet && (_scaffoldKey.currentState?.isDrawerOpen ?? false)) {
      Navigator.of(context).pop();
    }
    await _showPaperSheet<void>(
      (_) => TasksSheet(
        api: _api,
        initialTasks: _tasks,
        isOffline: _isOffline,
        onTasksChanged: (updated) {
          if (mounted) {
            setState(() => _tasks = updated);
          }
        },
      ),
    );
  }

  (DateTime, DateTime) _rangeForView(CalendarViewMode view) {
    // Pad by ±1 day in local time so evening/early-morning events in any
    // time zone (e.g. 6:30 PM CST = 00:30Z next day) are always fetched.
    switch (view) {
      case CalendarViewMode.year:
        return (
          DateTime(_selectedDate.year, 1, 0),
          DateTime(_selectedDate.year + 1, 1, 2),
        );
      case CalendarViewMode.month:
        final first = DateTime(_selectedDate.year, _selectedDate.month, 1);
        return (
          first.subtract(const Duration(days: 8)),
          DateTime(_selectedDate.year, _selectedDate.month + 1, 9),
        );
      case CalendarViewMode.week:
        final ws = startOfWeek(_selectedDate);
        return (
          DateTime(ws.year, ws.month, ws.day - 1),
          DateTime(ws.year, ws.month, ws.day + 8),
        );
      case CalendarViewMode.threeDay:
        return (
          DateTime(_selectedDate.year, _selectedDate.month, _selectedDate.day - 1),
          DateTime(_selectedDate.year, _selectedDate.month, _selectedDate.day + 4),
        );
      case CalendarViewMode.day:
        return (
          DateTime(_selectedDate.year, _selectedDate.month, _selectedDate.day - 1),
          DateTime(_selectedDate.year, _selectedDate.month, _selectedDate.day + 2),
        );
      case CalendarViewMode.agenda:
        return (
          DateTime(_selectedDate.year, _selectedDate.month, _selectedDate.day - 1),
          DateTime(_selectedDate.year, _selectedDate.month, _selectedDate.day + 15),
        );
    }
  }

  Future<void> _loadOccurrences([CalendarViewMode? view]) async {
    final effective = view ?? _lastEffectiveView ?? _view;
    try {
      await _fetchOccurrences(view: effective);
      if (!mounted) return;
      setState(() {
        _isOffline = false;
        _error = null;
      });
      await _writeCache();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _isOffline = true;
        if (_occurrences.isEmpty) {
          _error = err.toString();
        }
      });
    }
  }

  Future<void> _toggleCalendar(CalendarInfo cal) async {
    if (_isOffline) return;
    final nextHidden = !cal.hidden;
    setState(() {
      _calendars = _calendars
          .map((c) => c.id == cal.id ? c.copyWith(hidden: nextHidden) : c)
          .toList();
    });
    try {
      final updated = await _api.setCalendarHidden(cal.id, nextHidden);
      if (!mounted) return;
      setState(() {
        _calendars = _calendars
            .map((c) => c.id == cal.id ? updated : c)
            .toList();
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _calendars = _calendars
            .map((c) => c.id == cal.id ? cal : c)
            .toList();
      });
    }
  }

  Future<void> _disconnect() async {
    if (_busy) return;
    setState(() {
      _busy = true;
    });
    await _live.dispose();
    await _readCache.clear(cacheKey: _cacheKey);
    await widget.oidcClient.disconnect();
    if (!mounted) return;
    widget.onDisconnected(
      "Disconnected. Your phone's browser remains signed in to the Hub.",
    );
  }

  void _selectDate(DateTime date) {
    setState(() {
      _selectedDate = dateOnly(date);
    });
    _loadOccurrences();
  }

  Future<void> _openCreateEvent() async {
    if (_isOffline) return;
    final saved = await _showPaperSheet<bool>(
      (_) => EventEditorSheet(
        api: _api,
        calendars: _calendars,
        defaultTimeZone: _timeZone,
        initialDate: _selectedDate,
        onSave: (input) async {
          await _api.createEvent(input);
        },
      ),
    );
    if (saved == true && mounted) {
      await _loadOccurrences();
    }
  }

  Future<void> _openEventDetails(CalendarOccurrence occurrence) async {
    await _showPaperSheet<void>(
      (_) => EventDetailsSheet(
        api: _api,
        occurrence: occurrence,
        calendars: _calendars,
        defaultTimeZone: _timeZone,
        isOffline: _isOffline,
        onChanged: () {
          _loadOccurrences();
        },
      ),
    );
  }

  void _stepDate(CalendarViewMode view, int direction) {
    final d = _selectedDate;
    final next = switch (view) {
      CalendarViewMode.year => DateTime(d.year + direction, d.month, d.day),
      CalendarViewMode.month => DateTime(d.year, d.month + direction, 1),
      CalendarViewMode.week => DateTime(d.year, d.month, d.day + 7 * direction),
      CalendarViewMode.threeDay => DateTime(d.year, d.month, d.day + 3 * direction),
      CalendarViewMode.day => DateTime(d.year, d.month, d.day + direction),
      CalendarViewMode.agenda => DateTime(d.year, d.month, d.day + 7 * direction),
    };
    _selectDate(next);
  }

  String _headingText(CalendarViewMode view) {
    switch (view) {
      case CalendarViewMode.year:
        return '${_selectedDate.year}';
      case CalendarViewMode.month:
      case CalendarViewMode.week:
      case CalendarViewMode.agenda:
        return '${monthNames[_selectedDate.month - 1]} ${_selectedDate.year}';
      case CalendarViewMode.day:
      case CalendarViewMode.threeDay:
        return '${shortMonthNames[_selectedDate.month - 1]} ${_selectedDate.day}, ${_selectedDate.year}';
    }
  }

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final width = MediaQuery.sizeOf(context).width;
    final isTablet = width >= _tabletBreakpoint;

    final availableViews = isTablet
        ? CalendarViewMode.values
        : const [
            CalendarViewMode.agenda,
            CalendarViewMode.day,
            CalendarViewMode.threeDay,
            CalendarViewMode.month,
          ];

    final effectiveView = availableViews.contains(_view)
        ? _view
        : CalendarViewMode.day;
    _lastEffectiveView = effectiveView;

    final visibleCalendarIds = _calendars
        .where((c) => !c.hidden)
        .map((c) => c.id)
        .toSet();
    final calendarColors = <String, Color>{
      for (final c in _calendars) c.id: c.color,
    };
    final visibleOccurrences = _occurrences
        .where(
          (o) =>
              visibleCalendarIds.isEmpty && _calendars.isEmpty ||
              visibleCalendarIds.contains(o.calendarId),
        )
        .toList();

    final coverPanel = CoverPanel(
      selectedDate: _selectedDate,
      today: _today,
      calendars: _calendars,
      themeController: widget.themeController,
      userName: _userName,
      hubUrl: widget.session.hubUrl,
      appUrl: widget.session.appUrl,
      isOffline: _isOffline,
      busy: _busy,
      onSelectDate: (d) {
        _selectDate(d);
        if (!isTablet && (_scaffoldKey.currentState?.isDrawerOpen ?? false)) {
          Navigator.of(context).pop();
        }
      },
      onToggleCalendar: _toggleCalendar,
      onDisconnect: _disconnect,
      tasks: _tasks,
      onToggleTask: _toggleTask,
      onOpenTasks: () => _openTasksSheet(isTablet),
    );

    final mainContent = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _TopBar(
          isTablet: isTablet,
          heading: _headingText(effectiveView),
          selectedView: effectiveView,
          availableViews: availableViews,
          onOpenDrawer: () => _scaffoldKey.currentState?.openDrawer(),
          onPrev: () => _stepDate(effectiveView, -1),
          onNext: () => _stepDate(effectiveView, 1),
          onToday: () => _selectDate(_today),
          onSelectView: (mode) {
            setState(() {
              _view = mode;
            });
            _loadOccurrences(mode);
          },
        ),
        if (_loading)
          LinearProgressIndicator(
            minHeight: 2,
            color: paper.accent,
            backgroundColor: paper.line,
          ),
        if (_isOffline)
          Container(
            key: const Key('offline-banner'),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
            decoration: BoxDecoration(
              color: paper.surface2,
              border: Border(bottom: BorderSide(color: paper.line)),
            ),
            child: Row(
              children: [
                Icon(Icons.cloud_off_outlined, size: 15, color: paper.ink2),
                const SizedBox(width: 8),
                Text(
                  'Offline · Read-only',
                  style: TextStyle(
                    color: paper.ink2,
                    fontSize: 12,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ],
            ),
          ),
        if (_error != null && (_calendars.isEmpty || !_isOffline))
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            color: paper.surface2,
            child: Text(
              _error!,
              style: TextStyle(color: paper.danger, fontSize: 12),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        Expanded(
          child: Stack(
            children: [
              Positioned.fill(
                child: _buildActiveView(
                  effectiveView,
                  visibleOccurrences,
                  calendarColors,
                ),
              ),
              Positioned(
                right: 16,
                bottom: 16,
                child: _NewEventMarkerButton(
                  onPressed: _isOffline ? null : _openCreateEvent,
                ),
              ),
            ],
          ),
        ),
      ],
    );

    if (isTablet) {
      return Scaffold(
        key: _scaffoldKey,
        backgroundColor: paper.bg,
        body: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: 280, child: coverPanel),
            Container(width: 1, color: paper.line),
            Expanded(child: SafeArea(left: false, child: mainContent)),
          ],
        ),
      );
    }

    return Scaffold(
      key: _scaffoldKey,
      backgroundColor: paper.bg,
      drawer: Drawer(
        width: 280,
        shape: const RoundedRectangleBorder(),
        child: coverPanel,
      ),
      body: SafeArea(child: mainContent),
    );
  }

  Widget _buildActiveView(
    CalendarViewMode view,
    List<CalendarOccurrence> occurrences,
    Map<String, Color> calendarColors,
  ) {
    switch (view) {
      case CalendarViewMode.agenda:
        return AgendaView(
          selectedDate: _selectedDate,
          today: _today,
          occurrences: occurrences,
          calendarColors: calendarColors,
          onTapOccurrence: _openEventDetails,
        );
      case CalendarViewMode.day:
        return DayGridView(
          startDate: _selectedDate,
          dayCount: 1,
          today: _today,
          occurrences: occurrences,
          calendarColors: calendarColors,
          onTapOccurrence: _openEventDetails,
        );
      case CalendarViewMode.threeDay:
        return DayGridView(
          startDate: _selectedDate,
          dayCount: 3,
          today: _today,
          occurrences: occurrences,
          calendarColors: calendarColors,
          onTapOccurrence: _openEventDetails,
        );
      case CalendarViewMode.week:
        return DayGridView(
          startDate: startOfWeek(_selectedDate),
          dayCount: 7,
          today: _today,
          occurrences: occurrences,
          calendarColors: calendarColors,
          onTapOccurrence: _openEventDetails,
        );
      case CalendarViewMode.month:
        return MonthView(
          selectedDate: _selectedDate,
          today: _today,
          occurrences: occurrences,
          calendarColors: calendarColors,
          onSelectDate: _selectDate,
          onTapOccurrence: _openEventDetails,
        );
      case CalendarViewMode.year:
        return YearView(
          year: _selectedDate.year,
          selectedDate: _selectedDate,
          today: _today,
          occurrences: occurrences,
          onSelectDate: (d) {
            setState(() {
              _selectedDate = dateOnly(d);
              _view = CalendarViewMode.day;
            });
            _loadOccurrences();
          },
        );
    }
  }
}

class _TopBar extends StatelessWidget {
  const _TopBar({
    required this.isTablet,
    required this.heading,
    required this.selectedView,
    required this.availableViews,
    required this.onOpenDrawer,
    required this.onPrev,
    required this.onNext,
    required this.onToday,
    required this.onSelectView,
  });

  final bool isTablet;
  final String heading;
  final CalendarViewMode selectedView;
  final List<CalendarViewMode> availableViews;
  final VoidCallback onOpenDrawer;
  final VoidCallback onPrev;
  final VoidCallback onNext;
  final VoidCallback onToday;
  final ValueChanged<CalendarViewMode> onSelectView;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);

    final viewSwitcher = SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          for (final mode in availableViews) ...[
            _ViewTabButton(
              label: mode.label,
              selected: mode == selectedView,
              onTap: () => onSelectView(mode),
            ),
            if (mode != availableViews.last) const SizedBox(width: 4),
          ],
        ],
      ),
    );

    final todayButton = OutlinedButton(
      onPressed: onToday,
      style: OutlinedButton.styleFrom(
        foregroundColor: paper.ink,
        side: BorderSide(color: paper.line2),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        minimumSize: const Size(0, 32),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(paper.r),
        ),
      ),
      child: const Text(
        'Today',
        style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
      ),
    );

    return Container(
      decoration: BoxDecoration(
        color: paper.surface,
        border: Border(bottom: BorderSide(color: paper.line)),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      child: isTablet
          ? Row(
              children: [
                IconButton(
                  icon: Icon(Icons.chevron_left, color: paper.ink2, size: 20),
                  onPressed: onPrev,
                  visualDensity: VisualDensity.compact,
                  tooltip: 'Previous',
                ),
                IconButton(
                  icon: Icon(Icons.chevron_right, color: paper.ink2, size: 20),
                  onPressed: onNext,
                  visualDensity: VisualDensity.compact,
                  tooltip: 'Next',
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    heading,
                    style: paper.displayStyle(fontSize: 20),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                todayButton,
                const SizedBox(width: 12),
                viewSwitcher,
              ],
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    IconButton(
                      icon: Icon(Icons.menu, color: paper.ink, size: 22),
                      onPressed: onOpenDrawer,
                      visualDensity: VisualDensity.compact,
                      tooltip: 'Open Cover',
                    ),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        heading,
                        style: paper.displayStyle(fontSize: 19),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    IconButton(
                      icon: Icon(
                        Icons.chevron_left,
                        color: paper.ink2,
                        size: 20,
                      ),
                      onPressed: onPrev,
                      visualDensity: VisualDensity.compact,
                      tooltip: 'Previous',
                    ),
                    IconButton(
                      icon: Icon(
                        Icons.chevron_right,
                        color: paper.ink2,
                        size: 20,
                      ),
                      onPressed: onNext,
                      visualDensity: VisualDensity.compact,
                      tooltip: 'Next',
                    ),
                    const SizedBox(width: 4),
                    todayButton,
                  ],
                ),
                const SizedBox(height: 6),
                viewSwitcher,
              ],
            ),
    );
  }
}

class _ViewTabButton extends StatelessWidget {
  const _ViewTabButton({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);

    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? paper.accentSoft : Colors.transparent,
          borderRadius: BorderRadius.circular(paper.r),
          border: Border.all(
            color: selected ? paper.accent : paper.line,
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: selected ? paper.accent : paper.ink2,
            fontSize: 12.5,
            fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
          ),
        ),
      ),
    );
  }
}

class _NewEventMarkerButton extends StatelessWidget {
  const _NewEventMarkerButton({required this.onPressed});

  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    return Opacity(
      opacity: onPressed == null ? 0.5 : 1.0,
      child: Material(
        key: const Key('new-event-button'),
        color: paper.marker,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(paper.rLg),
          side: BorderSide(color: paper.markerInk.withValues(alpha: 0.14)),
        ),
        child: InkWell(
          onTap: onPressed,
          borderRadius: BorderRadius.circular(paper.rLg),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.add, color: paper.markerInk, size: 18),
                const SizedBox(width: 6),
                Text(
                  'New event',
                  style: TextStyle(
                    color: paper.markerInk,
                    fontSize: 13.5,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
