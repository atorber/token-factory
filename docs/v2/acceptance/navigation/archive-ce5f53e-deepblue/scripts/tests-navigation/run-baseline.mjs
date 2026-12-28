// 基线盘点（整改前）：逐角色抽取当前导航分组/条目、首页状态、逐页文案审计与运行错误。
// 产出 JSON 供 QA-report 的“整改前基线”对照使用；可安全在任何 main 快照上只读运行。
import { ensureDir, launch, newPage, loginAs, snapshotNav, clickNavByLabel, pageInfo, clearDiagnostics, diagnosticsOf, scanCopy, sleep, BASE } from './lib.mjs';
import { ROLES } from './roles.mjs';
import { writeFileSync } from 'node:fs';

const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-baseline.json';
const PORT = Number(process.env.TF_CDP_PORT || 9402);

async function main() {
  const { proc, port } = launch({ port: PORT });
  try {
    const cdp = await newPage(port, BASE);
    await sleep(1200);
    const report = { base: BASE, generatedAt: new Date().toISOString(), roles: {} };
    for (const role of ROLES) {
      await clearDiagnostics(cdp);
      await loginAs(cdp, role, BASE);
      const home = await pageInfo(cdp);
      const nav = await snapshotNav(cdp);
      const roleRec = { key: role.key, label: role.label, kind: role.kind, home: { url: home.url, crumb: home.crumb, title: home.title, textLen: home.textLen, alerts: home.alerts }, nav, pages: [] };
      for (const g of nav.groups) {
        for (const item of g.items) {
          if (item.hidden) continue;
          const label = item.label || item.title;
          if (!label) continue;
          await clearDiagnostics(cdp);
          const ok = await clickNavByLabel(cdp, label, BASE);
          if (!ok) { roleRec.pages.push({ group: g.group, label, ok: false, reason: 'nav item not clickable' }); continue; }
          await sleep(350);
          const info = await pageInfo(cdp);
          const diag = diagnosticsOf(cdp);
          const hits = scanCopy([info.crumb, info.title, info.mainText].join('\n'));
          roleRec.pages.push({
            group: g.group, label, ok: true,
            title: info.title, crumb: info.crumb, url: info.url, textLen: info.textLen,
            alerts: info.alerts, consoleErrors: diag.consoleErrors, httpErrors: diag.httpErrors,
            copyHits: hits.slice(0, 10), copyHitCount: hits.length,
          });
        }
      }
      report.roles[role.key] = roleRec;
      console.log(`baseline ${role.key}: groups=${nav.groups.length} items=${nav.groups.reduce((n, g) => n + g.items.length, 0)} home=${home.crumb.replace(/\n/g, ' ')}`);
    }
    ensureDir(OUT.replace(/\/[^/]+$/, ''));
    writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log('wrote', OUT);
    cdp.ws.close();
  } finally {
    proc.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });