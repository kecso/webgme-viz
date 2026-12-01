import { describe, expect, it } from 'vitest';
import { useLive } from './helpers/live';

/** `<gme-app>`, the stock-client connector and context-wired elements against the real server. */
describe('<gme-app> and the connector on a live webgme server', () => {
  const live = useLive();

  it('connects the stock client to the page origin, selects the project/branch and reports errors clearly', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { viz, waitFor } = window.live;
        const gmeConfig = await (await fetch('/gmeConfig.json')).json();
        const connector = viz.app.createWebGmeBrowserConnector({ gmeConfig });
        const out: Record<string, unknown> = {};

        const connected = await connector.connect({
          serverUrl: location.origin,
          projectId: 'guest+SignalFlow',
          branchName: 'dev',
        });
        const client = connected.client as unknown as Record<string, (...a: unknown[]) => unknown>;
        await waitFor(() => client['getNode']!(''), 'the root node');
        out['project'] = client['getActiveProjectId']!();
        out['branch'] = client['getActiveBranchName']!();
        out['hasDevOnlyConcept'] = (client['getAllMetaNodes']!() as Array<{ getAttribute(k: string): string }>).some(
          (n) => n.getAttribute('name') === 'Filter',
        );
        await connected.disconnect?.();

        const wrongOrigin = await connector
          .connect({ serverUrl: 'http://example.invalid:9999', projectId: 'guest+SignalFlow' })
          .then(() => 'connected', (e: Error) => e.message);
        out['crossOrigin'] = wrongOrigin;

        const missing = await connector
          .connect({ serverUrl: location.origin, projectId: 'guest+DoesNotExist' })
          .then(() => 'connected', (e: Error) => e.message);
        out['missingProject'] = missing;
        return out;
      }),
    );
    expect(r['project']).toBe('guest+SignalFlow');
    expect(r['branch']).toBe('dev');
    expect(r['hasDevOnlyConcept']).toBe(true); // the dev branch has the Filter concept, master does not
    expect(r['crossOrigin']).toMatch(/connects to the page origin/);
    expect(String(r['missingProject'])).not.toBe('connected');
  });

  it('<gme-app> connects, reflects the session in its attributes and reconnects when attributes change', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { viz, waitFor } = window.live;
        viz.app.defineAppElement();
        const gmeConfig = await (await fetch('/gmeConfig.json')).json();
        const app = document.createElement('gme-app') as unknown as HTMLElement & {
          connector: unknown;
          workspace: { getState(): { status: string; projectId: string | null; branchName: string | null; readOnly: boolean }; getClient(): Record<string, (...a: unknown[]) => unknown> | null };
          disconnect(): Promise<void>;
        };
        app.setAttribute('server', location.origin);
        app.setAttribute('project', 'guest+SignalFlow');
        app.setAttribute('branch', 'master');
        const events: string[] = [];
        app.addEventListener('gme-workspace-change', (e) => events.push((e as CustomEvent<{ status: string }>).detail.status));
        document.body.appendChild(app);
        app.connector = viz.app.createWebGmeBrowserConnector({ gmeConfig });

        await waitFor(() => app.workspace.getState().status === 'connected', 'the app to connect', 15000);
        const first = { ...app.workspace.getState(), concepts: conceptNames(app) };
        function conceptNames(a: typeof app): string[] {
          const c = a.workspace.getClient()!;
          return (c['getAllMetaNodes']!() as Array<{ getAttribute(k: string): string }>).map((n) => n.getAttribute('name')).sort();
        }

        app.setAttribute('branch', 'dev');
        await waitFor(() => app.workspace.getState().branchName === 'dev' && app.workspace.getState().status === 'connected', 'the dev branch', 15000);
        await waitFor(() => conceptNames(app).includes('Filter'), 'the dev concepts', 15000);
        const second = { ...app.workspace.getState(), concepts: conceptNames(app) };

        await app.disconnect();
        const final = app.workspace.getState().status;
        app.remove();
        return { first, second, final, events: [...new Set(events)] };
      }),
    );
    expect(r.first).toMatchObject({ status: 'connected', projectId: 'guest+SignalFlow', branchName: 'master', readOnly: false });
    expect(r.first.concepts).not.toContain('Filter');
    expect(r.second).toMatchObject({ status: 'connected', branchName: 'dev' });
    expect(r.second.concepts).toContain('Filter');
    expect(r.final).toBe('disconnected');
    expect(r.events).toContain('connected');
  });

  it('context-wired elements (object browser, project manager) pick the live client up from <gme-app>', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { viz, waitFor, sleep } = window.live;
        viz.app.defineAppElement();
        viz.objectBrowser.defineObjectBrowserElement();
        viz.projectManager.defineProjectManagerElement();
        const gmeConfig = await (await fetch('/gmeConfig.json')).json();
        const app = document.createElement('gme-app') as HTMLElement & { connector: unknown };
        app.setAttribute('project', 'guest+SignalFlow');
        app.setAttribute('branch', 'master');
        const browser = document.createElement('gme-object-browser');
        const manager = document.createElement('gme-project-manager');
        app.append(browser, manager);
        document.body.appendChild(app);
        app.connector = viz.app.createWebGmeBrowserConnector({ gmeConfig });
        const text = (el: Element) => {
          const parts: string[] = [];
          el.shadowRoot?.querySelectorAll('*').forEach((n) => {
            if (n.tagName !== 'STYLE' && n.children.length === 0) parts.push(n.textContent ?? '');
          });
          return parts.join(' ').replace(/\s+/g, ' ');
        };
        await waitFor(() => /ROOT \(\d+\).*Gain/.test(text(browser)), 'the object browser to show the model tree', 15000);
        await waitFor(() => /SignalFlow/.test(text(manager)), 'the project manager to show the project', 15000);
        await sleep(100);
        const out = { browser: /ROOT \(\d+\).*System/.test(text(browser)), manager: /Project Manager SignalFlow/.test(text(manager)) };
        app.remove();
        return out;
      }),
    );
    expect(r).toEqual({ browser: true, manager: true });
  });

  it('bridges live client status, undo/redo and notifications into <gme-toolbar> and <gme-footer>', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { fork, open, viz, waitFor, sleep } = window.live;
        const seed = await open('guest+SignalFlow');
        const projectId = await fork(seed, 'guest+SignalFlow', 'LiveFooter');
        const gmeConfig = await (await fetch('/gmeConfig.json')).json();

        viz.app.defineAppElement();
        viz.toolbar.defineToolbarElement();
        viz.toolbar.defineFooterElement();

        const app = document.createElement('gme-app') as HTMLElement & {
          connector: unknown;
          workspace: {
            getState(): {
              status: string;
              networkStatus: string | null;
              branchStatus: string | null;
              canUndo: boolean;
              canRedo: boolean;
              notifications: Array<{ message: string }>;
            };
            getClient(): {
              setAttribute(id: string, k: string, v: unknown): void;
              notifyUser(msg: string): void;
            } | null;
            undo(): Promise<void>;
            redo(): Promise<void>;
          };
          disconnect(): Promise<void>;
        };
        app.setAttribute('project', projectId);
        app.setAttribute('branch', 'master');

        const toolbar = document.createElement('gme-toolbar');
        const footer = document.createElement('gme-footer');
        app.append(toolbar, footer);
        document.body.appendChild(app);
        app.connector = viz.app.createWebGmeBrowserConnector({ gmeConfig });

        await waitFor(
          () => app.workspace.getState().status === 'connected' && app.workspace.getState().networkStatus === 'CONNECTED',
          'live client status bridge',
          15000,
        );
        await sleep(100);

        const footerText = () =>
          [...(footer.shadowRoot?.querySelectorAll('[data-tb-id]') ?? [])].map((n) => ({
            id: (n as HTMLElement).dataset['tbId'],
            text: n.textContent,
          }));
        const toolbarIds = () =>
          [...(toolbar.shadowRoot?.querySelectorAll('[data-tb-id]') ?? [])].map(
            (n) => (n as HTMLElement).dataset['tbId'],
          );

        const initialFooter = footerText();
        const initialToolbar = toolbarIds();

        // Real edit enables undo, then undo enables redo, and notifyUser surfaces in footer
        const client = app.workspace.getClient()!;
        client.setAttribute('', 'name', 'LiveFooterRenamed');
        await waitFor(() => app.workspace.getState().canUndo === true, 'undo available', 10000);
        await app.workspace.undo();
        await waitFor(() => app.workspace.getState().canRedo === true, 'redo available', 10000);
        client.notifyUser('Hello from live server');
        await waitFor(
          () => app.workspace.getState().notifications.some((n) => n.message === 'Hello from live server'),
          'notification delivered',
          5000,
        );
        await sleep(50);

        const afterEdit = {
          state: {
            networkStatus: app.workspace.getState().networkStatus,
            branchStatus: app.workspace.getState().branchStatus,
            canRedo: app.workspace.getState().canRedo,
          },
          footer: footerText(),
        };

        await app.disconnect();
        app.remove();
        return { initialFooter, initialToolbar, afterEdit };
      }),
    );

    // Status badges go to <gme-footer>, Undo/Redo buttons stay on <gme-toolbar>
    expect(r.initialToolbar).toEqual(expect.arrayContaining(['gme:undo', 'gme:redo']));
    expect(r.initialToolbar).not.toContain('gme:status-network');
    expect(r.initialFooter.map((x) => x.id)).toEqual(
      expect.arrayContaining(['gme:status-network', 'gme:status-session']),
    );
    expect(r.initialFooter.find((x) => x.id === 'gme:status-network')?.text).toBe('Online');
    expect(r.afterEdit.state.networkStatus).toBe('CONNECTED');
    expect(r.afterEdit.state.canRedo).toBe(true);
    expect(r.afterEdit.footer.some((x) => x.id === 'gme:status-notifications')).toBe(true);
  });
});
