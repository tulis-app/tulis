/**
 * The picture and verse of `tulis sakura`. Both are fixed text written here:
 * nothing is read, generated or chosen at random.
 */
import type { CliStream } from "./cli-io.js";
import { usesColour } from "./style.js";

const PICTURE: readonly string[] = [
  "            .o& %%&&&%@@.&",
  "       **&%&& @&%@% @@@@@*@&@&&",
  "    *. @%@& %@*&@@@*@%@&@@@@@*@&*&             __/\\_/\\__",
  "  &o &%&@&%&%@@&@@@%@*@*&@%*@&&*@.*   '      /'  .  '  '\\",
  " *&@ %%&%%&@@&@&&@&&*&*&&@@%*@& @@o*       /'  :   .  :  '\\",
  "  &o@@@%&@%%@@*&@@ &@&@@@ @%%&&@**       /' /\\/'\\/\\/\\/'\\/\\ '\\",
  "    .*@@%% %@@@@@%%@%***@&&@@ o       ./'                   '\\",
  "   *&@%&*.    \\\\   | /  _/.&@&*      /'                       '\\",
  "  .*@&*   .    \\\\  |/ _/   *&*.    /'                           '\\",
  "    '*.         \\\\ |//  '   '*   /'                               '\\",
  "        '        \\   /     '   /'                                   '\\",
  "_________________|  |_________________________.-.*__________________________",
  "   ------      --|  | --.---        ---   ---(###)   ---   -*       ------",
  "     ~~.       ~/  /      ~~  .~~    ~~~     _)#(_        ~~~~~~     ~~~~~~",
  " ---        ----|  |  --        --      --- /     \\         ----    .---",
  "  ~~   ~~  .   ~|  |      ~.~~      ~~   ~ / |===| \\ ~~~~~~      ~~~~~~",
  "---         ----|  \\ --     ----  .------  \\_|[_]|_/    ---   *    --   --",
  "   ~~~*       ~~|   |  ~~.        ~~~      ~ |===|  ~~~~~~      ~~~   ~~~~",
  "    ----   --- /    \\---       ' --   ---    |   |      --         ----",
  "_.-'\"'-.__.-\"_/  /\\  \\______________________ |   | _________________________",
  "         *                  *                |   |        .",
  "                    *              .        /_____\\",
];

/**
 * One letter for the colour of each character of PICTURE. A space is unpainted:
 * the snow on the mountain is in the terminal's own text colour, because white
 * can't be seen on a light background.
 */
const COLOUR_LETTERS: readonly string[] = [
  "            ppp ppppPppPPp",
  "       pPpppp pPPpp pPPpppppPpP",
  "    pp pppP ppPppPPpPpPppppppppPpP",
  "  pp PpPpPpPPPpPPPpppppppPpppPppPpp   p",
  " pPp PpPpPPpPpPpppPppPpPppppppp pppp",
  "  ppppppppPppPPppP PpPppp pppPpppp",
  "    pPpPpp ppPppPpPPpppPppppp p       pbb                   bb",
  "   ppppppp    tt   t t  ttppppp      bb                       bb",
  "  ppppp   p    tt  tt tt   pppp    bb                           bb",
  "    ppp         tt ttt  p   pp   bb                               bb",
  "        p        t   t     p   bb                                   bb",
  "gggggggggggggggggt  tggggggggggggggggggggggggghhhpgggggggggggggggggggggggggg",
  "   cccccc      cct  t ccpccc        ccc   ccchhhhh   ccc   cp       cccccc",
  "     ccp       ct  t      cc  pcc    ccc     kkhkk        cccccc     cccccc",
  " ccc        cccct  t  cc        cc      ccc k     k         cccc    pccc",
  "  cc   cc  p   ct  t      cpcc      cc   c k koook k cccccc      cccccc",
  "ccc         cccct  t cc     cccc  pcccccc  kkkoookkk    ccc   p    cc   cc",
  "   cccp       cct   t  ccp        ccc      c koook  cccccc      ccc   cccc",
  "    cccc   ccc t    tccc       p cc   ccc    k   k      cc         cccc",
  "gggggggggggggtt  tt  ttggggggggggggggggggggg k   k ggggggggggggggggggggggggg",
  "         p                  p                k   k        p",
  "                    p              p        kkkkkkk",
];

/** The 256-colour number for each letter. */
const COLOURS: Readonly<Record<string, number>> = {
  b: 111, // mountain
  g: 107, // shores
  c: 73, // water
  t: 137, // trunk
  p: 218, // blossom
  P: 224, // pale blossom
  h: 250, // hair
  k: 167, // kimono
  o: 179, // sash
};

const VERSE: readonly string[] = [
  "Bunga Sakura gugur di ujana,",
  "Kelopaknya merantau di tanah bumi,",
  "Menanti kepulangan si sang wira,",
  "Sang dewi pula setia menanti.",
];
const AUTHOR = "- Khairul Amirin";
const INDENT = "    ";

const ESCAPE = "\u001b[";

/** One row of the picture, with one colour code around each run of a colour. */
function paintRow(row: string, letters: string): string {
  let painted = "";
  let current: number | undefined;
  for (const [index, character] of Array.from(row).entries()) {
    const colour = COLOURS[letters.charAt(index)];
    if (colour !== current) {
      if (current !== undefined) painted += `${ESCAPE}39m`;
      if (colour !== undefined) painted += `${ESCAPE}38;5;${String(colour)}m`;
      current = colour;
    }
    painted += character;
  }
  return current === undefined ? painted : `${painted}${ESCAPE}39m`;
}

/** The whole output, coloured and italic only where `style.ts` would colour. */
export function sakuraText(stream: CliStream, env: NodeJS.ProcessEnv): string {
  const colour = usesColour(stream, env);
  const picture = colour
    ? PICTURE.map((row, index) => paintRow(row, COLOUR_LETTERS[index] ?? ""))
    : PICTURE;
  const verse = VERSE.map((line) =>
    colour ? `${INDENT}${ESCAPE}3m${line}${ESCAPE}23m` : `${INDENT}${line}`,
  );
  return `${[...picture, "", ...verse, "", `${INDENT}${AUTHOR}`].join("\n")}\n`;
}
