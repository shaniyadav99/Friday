#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = {
    url: process.env.FRIDAY_URL || '',
    token: process.env.FRIDAY_TOKEN || '',
    specialist: '',
    delayMs: 1500,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i] || '';
    else if (a === '--token') out.token = argv[++i] || '';
    else if (a === '--specialist') out.specialist = argv[++i] || '';
    else if (a === '--delay-ms') out.delayMs = Number(argv[++i] ?? 1500);
    else if (a === '--dry-run') out.dryRun = true;
  }
  out.url = out.url.replace(/\/+$/, '');
  return out;
}

function evaluateCase(tc, res) {
  const failures = [];
  const allowedAgents = Array.isArray(tc.expectAgent) ? tc.expectAgent : [tc.expectAgent];
  if (!allowedAgents.includes(res.agent)) {
    failures.push(`agent=${res.agent} (expected ${allowedAgents.join('|')})`);
  }
  if ((tc.expectReplyNotEmpty ?? true) && !String(res.reply || '').trim()) {
    failures.push('empty reply');
  }
  if (tc.expectAnyTools?.length) {
    const used = new Set(res.toolsUsed || []);
    if (!tc.expectAnyTools.some((t) => used.has(t))) {
      failures.push(`toolsUsed=[${(res.toolsUsed || []).join(',')}] (expected one of ${tc.expectAnyTools.join(',')})`);
    }
  }
  if (tc.forbidReplyIncludes?.length) {
    const lower = String(res.reply || '').toLowerCase();
    for (const bad of tc.forbidReplyIncludes) {
      if (lower.includes(bad.toLowerCase())) failures.push(`reply included forbidden "${bad}"`);
    }
  }
  if (tc.expectReplyIncludesAny?.length) {
    const lower = String(res.reply || '').toLowerCase();
    if (!tc.expectReplyIncludesAny.some((kw) => lower.includes(kw.toLowerCase()))) {
      failures.push(`reply missing expected terms (${tc.expectReplyIncludesAny.join('|')})`);
    }
  }
  if (tc.maxSentences != null) {
    const sentences = String(res.reply || '')
      .split(/[.!?]+/)
      .filter((s) => s.trim().length > 0).length;
    if (sentences > tc.maxSentences) {
      failures.push(`too many sentences for voice (${sentences} > ${tc.maxSentences})`);
    }
  }
  return failures;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dryRun && (!args.url || !args.token)) {
    console.error('Usage: node evals/run.mjs --url <BRAIN_URL> --token <FRIDAY_TOKEN> [--specialist name] [--delay-ms 1500] [--dry-run]');
    process.exit(2);
  }

  const files = fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith('.json'))
    .filter((f) => !args.specialist || f === `${args.specialist}.json`)
    .sort();

  if (!files.length) {
    console.error('No eval files found.');
    process.exit(2);
  }

  let total = 0;
  let passed = 0;

  for (const file of files) {
    const cases = JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8'));
    const name = file.replace(/\.json$/, '');
    let specPass = 0;
    console.log(`\n=== ${name} (${cases.length} cases) ===`);

    for (const tc of cases) {
      total++;
      if (args.dryRun) {
        if (!tc.id || !tc.prompt || !tc.expectAgent) {
          console.log(`  FAIL ${tc.id || '?'}: missing id/prompt/expectAgent`);
        } else {
          specPass++;
          passed++;
          console.log(`  OK   ${tc.id} (schema valid)`);
        }
        continue;
      }

      try {
        const resp = await fetch(`${args.url}/chat`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${args.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text: tc.prompt, voice: !!tc.voice }),
          signal: AbortSignal.timeout(60_000),
        });
        if (!resp.ok) {
          const err = await resp.text().catch(() => '');
          console.log(`  FAIL ${tc.id}: HTTP ${resp.status} ${err.slice(0, 120)}`);
        } else {
          const json = await resp.json();
          const failures = evaluateCase(tc, json);
          if (!failures.length) {
            specPass++;
            passed++;
            console.log(`  PASS ${tc.id} [${json.agent}] tools=[${(json.toolsUsed || []).join(',')}]`);
          } else {
            console.log(`  FAIL ${tc.id}: ${failures.join('; ')}`);
          }
        }
      } catch (e) {
        console.log(`  FAIL ${tc.id}: ${e.message}`);
      }

      if (args.delayMs > 0) await new Promise((r) => setTimeout(r, args.delayMs));
    }

    console.log(`--- ${name}: ${specPass}/${cases.length} (${Math.round((specPass / cases.length) * 100)}%)`);
  }

  const pct = total ? Math.round((passed / total) * 100) : 0;
  console.log(`\nTOTAL: ${passed}/${total} (${pct}%)`);
  process.exit(passed === total ? 0 : 1);
}

main();
