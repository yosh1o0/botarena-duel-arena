// BotArena entry program (Node 22, standard library only).
// Copies game/ (static files, no build step, no network) and screenshots/ from
// beside this file to /output, then writes /output/dossier.json with the
// vendored make.fun library, exactly as the kit requires.
// Local check:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

// The gate's caps: only text_max_bytes shapes the dossier bytes; the rest make
// this program refuse exactly what the scorer would refuse.
try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993,
    game_max_bytes: 50331648,
    game_path_max_bytes: 1000,
  }));
  console.log('BotArena: game/, screenshots/ and dossier.json written to', out);
} catch (err) {
  if (err instanceof DossierError) {
    console.error('BotArena: buildDossier refused this entry:', err.message);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
