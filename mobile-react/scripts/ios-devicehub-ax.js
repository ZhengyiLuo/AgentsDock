// Read-only JXA, scoped to DeviceHub. Never activates, clicks or changes an app.
function run(args) {
  const bundleId = 'com.apple.dt.Devices';
  const started = Date.now();
  const deadlineMs = args[2] === '--readiness-probe' ? 6000 : 20000;
  const maxNodes = 500;
  const maxDepth = 14;
  let nodes = 0;
  let truncated = false;
  const windowNameScope = args.length ? args[0] : null;
  // This opt-in is supplied only by the smoke caller after assertHosted().
  // Ordinary/local invocations continue to skip unrelated window contents.
  const hostedFullWindows = args[1] === '--hosted-full-window-trees';
  const result = { schemaVersion: 1, bundleId, status: 'starting', readOnly: true, windowNameScope, hostedFullWindows, processes: [] };
  function denied(error) {
    return [-1743, -25211].includes(Number(error.number)) ||
      /not authorized|not allowed assistive|not allowed to send|accessibility access/i.test(String(error));
  }
  function read(thunk) {
    try { return thunk(); }
    catch (error) { if (denied(error)) throw error; return undefined; }
  }
  function snapshot(element, depth) {
    if (nodes >= maxNodes || depth > maxDepth || Date.now() - started > deadlineMs) {
      truncated = true;
      return { truncated: true };
    }
    nodes += 1;
    const item = {};
    const properties = read(function () { return element.properties(); }) || {};
    ['role', 'subrole', 'name', 'title', 'description', 'enabled'].forEach(function (key) {
      const value = properties[key];
      if (typeof value === 'string') item[key] = value.slice(0, 256);
      else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) item[key] = value;
    });
    const fields = { identifier: 'AXIdentifier' };
    // Discovery only, enabled by the disposable hosted caller. Values/actions
    // help identify the selected owned row and actual controls without clicking.
    if (hostedFullWindows) Object.assign(fields, { selected: 'AXSelected', value: 'AXValue' });
    if (item.role === 'AXMenuItem') Object.assign(fields, { shortcut: 'AXMenuItemCmdChar', shortcutModifiers: 'AXMenuItemCmdModifiers' });
    Object.keys(fields).forEach(function (key) {
      const value = read(function () { return element.attributes.byName(fields[key]).value(); });
      if (typeof value === 'string') item[key] = value.slice(0, 256);
      else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) item[key] = value;
    });
    if (hostedFullWindows) {
      const actions = read(function () { return element.actions(); }) || [];
      item.actions = actions.slice(0, 8).map(function (action) {
        const name = read(function () { return action.name(); });
        return typeof name === 'string' ? name.slice(0, 80) : null;
      }).filter(function (name) { return name !== null; });
    }
    const children = read(function () { return element.uiElements(); }) || [];
    if (children.length) {
      item.children = [];
      for (let i = 0; i < children.length; i += 1) {
        if (nodes >= maxNodes || Date.now() - started > deadlineMs) { truncated = true; item.omittedChildren = children.length - i; break; }
        item.children.push(snapshot(children[i], depth + 1));
      }
    }
    return item;
  }
  try {
    const processes = Application('System Events').applicationProcesses.whose({ bundleIdentifier: bundleId })();
    for (let i = 0; i < processes.length; i += 1) {
      const process = processes[i];
      const windows = read(function () { return process.windows(); }) || [];
      const menuBars = read(function () { return process.menuBars(); }) || [];
      const details = [];
      const item = { name: read(function () { return process.name(); }), pid: read(function () { return process.unixId(); }),
        windowCount: windows.length, menuBarCount: menuBars.length, windowStatus: windows.length ? 'windows_present' : 'no_windows' };
      // Collect small menu summaries before any potentially expensive tree.
      item.menuBars = menuBars.map(function (bar) {
          const entries = read(function () { return bar.menuBarItems(); }) || [];
          const priority = ['Controls', 'Device', 'View'];
          const selected = entries.map(function (entry) { return { entry, title: read(function () { return entry.name(); }) }; })
            .filter(function (item) { return priority.includes(item.title); })
            .sort(function (a, b) { return priority.indexOf(a.title) - priority.indexOf(b.title); });
          selected.forEach(function (entry) { details.push(entry.entry); });
          return { summaries: selected.map(function (entry) {
            const menus = read(function () { return entry.entry.menus(); }) || [];
            return { title: entry.title, menus: menus.map(function (menu) {
              return { items: read(function () { return menu.menuItems.name(); }) || [] };
            }) };
          }) };
      });
      let matchingWindows = 0;
      item.windows = windows.map(function (element) {
        const title = read(function () { return element.name(); });
        const owned = windowNameScope && typeof title === 'string' && title.includes(windowNameScope);
        if (owned) matchingWindows += 1;
        if (owned || hostedFullWindows) return snapshot(element, 0);
        return { contentsSkipped: true };
      });
      item.ownedWindowMatches = matchingWindows;
      item.ownedWindowStatus = !windowNameScope ? 'not_requested' : matchingWindows ? 'matched' : 'owned_window_not_found';
      if (!matchingWindows) item.menuDetails = details.map(function (entry) { return snapshot(entry, 0); });
      result.processes.push(item);
    }
    result.status = !processes.length ? 'not_running' :
      !result.processes.some(function (p) { return p.windowCount || p.menuBarCount; }) ? 'no_ui' : truncated ? 'partial' : 'captured';
  } catch (error) {
    result.status = denied(error) ? 'permission_denied' : 'failed';
    result.error = { number: Number(error.number) || null, message: String(error) };
  }
  result.nodes = nodes;
  result.truncated = truncated;
  result.elapsedMs = Date.now() - started;
  return JSON.stringify(result);
}
