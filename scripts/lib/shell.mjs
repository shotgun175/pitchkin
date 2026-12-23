// Reads the bash of a workflow's run steps into commands, so that each command can be judged by
// itself. It knows quotes, comments, line continuations, separators and $( ). What it does not know
// it reports as a problem, so that a rule never passes on text it misread.

/** Words that stand before a command's name. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', 'time', '!', '{']);
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
const REDIRECTION = /&>>?|<<<|<<|[<>]&|>>|>\||[<>]/y;
const ENV_SPLIT = /^(?:-[a-zA-Z0]*S|--split)/;
const PLAIN_NAME = /^(?:[\w.+:@%-]+|\[\[?|\})$/;
/** Commands that run the command after them, each with its short options that take a value. */
const RUNNERS = new Map([
  ['env', 'uC'],
  ['sudo', 'CDghpRrTtUu'],
  ['command', ''],
  ['exec', 'a'],
  ['xargs', 'adEILnPs'],
]);
const SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'pwsh', 'powershell']);

/**
 * @typedef {object} Command
 * @property {number} line The 0-based line of its first word.
 * @property {string[]} words Its words without quotes; "$()" stands for a command substitution, "$(())" for arithmetic.
 */

/**
 * @typedef {object} ShellProblem
 * @property {number} line The 0-based line.
 * @property {string} what What cannot be read.
 */

/**
 * Returns the program a word names: the last part of its path, in lower case, without .exe or .cmd.
 *
 * @param {string} word A word.
 * @returns {string} The program's name.
 */
export function programName(word) {
  return (word.split('/').pop() ?? '').toLowerCase().replace(/\.(?:exe|cmd|ps1)$/, '');
}

/**
 * Returns a command's name: its first word after keywords and variable assignments.
 *
 * @param {string[]} words The command's words.
 * @returns {string | undefined} The name, or undefined for an assignment or a lone keyword.
 */
function commandName(words) {
  return words.find((word) => !KEYWORDS.has(word) && !ASSIGNMENT.test(word));
}

/**
 * Finds the words of a command that name a program: its name and, after sudo, env and the like, the
 * word they run. After a long option such as --user the next word counts too, because it is either
 * the option's value or the program.
 *
 * @param {string[]} words The command's words.
 * @returns {number[]} Their places in the command.
 */
export function programPlaces(words) {
  const first = words.findIndex((word) => !KEYWORDS.has(word) && !ASSIGNMENT.test(word));
  if (first === -1) return [];
  const places = [first];
  let runner = programName(words[first] ?? '');
  for (let at = first + 1; at < words.length; at += 1) {
    const valued = RUNNERS.get(runner);
    const word = words[at] ?? '';
    if (valued === undefined) break;
    // "command -v x" looks x up and runs nothing.
    if (runner === 'command' && /^-[vV]$/.test(word)) break;
    if (/^&?[<>]/.test(word)) {
      at += 1; // The file of a redirection.
    } else if (ASSIGNMENT.test(word) || (/^\d+$/.test(word) && /^[<>]/.test(words[at + 1] ?? ''))) {
      continue;
    } else if (/^--./.test(word)) {
      if (word.includes('=')) continue;
      at += 1;
      if (at < words.length) places.push(at);
    } else if (word.startsWith('-')) {
      // In -n1 the value is attached; after -n, and after -0n, it is the next word.
      if ([...word].findIndex((letter) => valued.includes(letter)) === word.length - 1) at += 1;
    } else {
      places.push(at);
      runner = programName(word);
    }
  }
  return places;
}

/**
 * Finds the ways a command can hide what it runs.
 *
 * @param {Command} command A command.
 * @returns {ShellProblem[]} Problems.
 */
function hiddenCommand({ line, words }) {
  const places = programPlaces(words);
  const programs = places.map((place) => words[place] ?? '');
  const unclear = places.find(
    (place) => !PLAIN_NAME.test((words[place] ?? '').split('/').pop() ?? ''),
  );
  if (unclear !== undefined) {
    // Only the program knows whether its long option takes the next word as a value.
    const hint = words.slice(0, unclear).some((word) => /^--[^=]+$/.test(word))
      ? '; after a long option, write its value as --option="$X", or use the short form of the option'
      : '';
    return [
      { line, what: `a command named by a variable or a pattern (${words[unclear]})${hint}` },
    ];
  }
  for (const name of ['eval', 'trap']) if (words.includes(name)) return [{ line, what: name }];
  if (
    programs.some((name) => programName(name) === 'env') &&
    words.some((word) => ENV_SPLIT.test(word))
  )
    return [{ line, what: 'env -S, which splits a text into a command' }];
  const shell = words.findIndex((word) => SHELLS.has(programName(word)));
  if (shell !== -1 && !/^[^-<>]/.test(words[shell + 1] ?? ''))
    return [{ line, what: `${words[shell]} without a script file as its first argument` }];
  return [];
}

/**
 * Reads a bash script.
 *
 * @param {string} text The script.
 * @returns {{ commands: Command[], problems: ShellProblem[] }} Every command, those inside $( ) and
 *   ( ) included, and what could not be read.
 */
export function readShell(text) {
  /** @type {Command[]} */
  const commands = [];
  /** @type {ShellProblem[]} */
  const problems = [];
  let at = 0;
  let line = 0;

  /** @returns {string} The next character, counting lines. */
  function take() {
    const char = text[at] ?? '';
    at += 1;
    if (char === '\n') line += 1;
    return char;
  }

  /**
   * Reads what follows an opening parenthesis, up to the one that closes it. Like bash, it takes
   * "((" for arithmetic only when the two parentheses that close it stand together, and for commands
   * otherwise, as in "((a); b)" and "((a); (b))".
   *
   * @returns {string} What it stands for after a "$": "$()", or "$(())" for arithmetic without
   *   commands.
   */
  function readParentheses() {
    if (text[at] !== '(') {
      readCommands(true, false);
      return '$()';
    }
    at += 1;
    const start = at;
    readCommands(true, true);
    if (text[at] === ')') {
      at += 1;
      return text.slice(start, at).includes('$(') ? '$()' : '$(())';
    }
    problems.push({ line, what: '"((" that does not end in its own "))"' });
    readCommands(true, false);
    return '$()';
  }

  /**
   * Reads the rest of a double-quoted string.
   *
   * @returns {string} Its text.
   */
  function readDoubleQuoted() {
    let value = '';
    while (at < text.length) {
      if (text.startsWith('$(', at)) {
        at += 2;
        value += readParentheses();
        continue;
      }
      const char = take();
      if (char === '"') return value;
      if (char === '`') problems.push({ line, what: 'backticks; use $( )' });
      if (char === '\\') {
        const next = take();
        if (next !== '\n') value += /["$`\\]/.test(next) ? next : `\\${next}`;
      } else {
        value += char;
      }
    }
    problems.push({ line, what: 'a quote that never closes' });
    return value;
  }

  /**
   * Reads the rest of a single-quoted string.
   *
   * @returns {string} Its text.
   */
  function readSingleQuoted() {
    let value = '';
    while (at < text.length) {
      const char = take();
      if (char === "'") return value;
      value += char;
    }
    problems.push({ line, what: 'a quote that never closes' });
    return value;
  }

  /**
   * Reads commands up to the end of the text or, when nested, to the closing parenthesis.
   *
   * @param {boolean} nested Inside parentheses.
   * @param {boolean} noCommands Inside (( )) or an array, where words are not commands.
   * @returns {void}
   */
  function readCommands(nested, noCommands) {
    /** @type {Command} */
    let command = { line, words: [] };
    /** @type {string | null} */
    let word = null;
    /** @param {string} piece @returns {void} */
    const add = (piece) => {
      if (word === null && command.words.length === 0) command.line = line;
      word = (word ?? '') + piece;
    };
    const endWord = () => {
      if (word !== null) command.words.push(word);
      word = null;
    };
    const endCommand = () => {
      endWord();
      if (command.words.length > 0 && !noCommands) commands.push(command);
      command = { line, words: [] };
    };

    while (at < text.length) {
      // Inside [[ ]], operators and parentheses belong to the test.
      const inTest = commandName(command.words) === '[[' && !command.words.includes(']]');
      REDIRECTION.lastIndex = at;
      const redirection = REDIRECTION.exec(text)?.[0];
      if (text.startsWith('$(', at)) {
        add('');
        at += 2;
        add(readParentheses());
      } else if (text.startsWith("$'", at)) {
        problems.push({ line, what: "a $' ' string" });
        at += 1;
      } else if (redirection === '<<' && !noCommands) {
        problems.push({ line, what: 'a here-document; use printf' });
        at += 2;
      } else if (redirection !== undefined) {
        endWord();
        command.words.push(redirection);
        at += redirection.length;
      } else {
        const char = take();
        if (char === "'") {
          add('');
          add(readSingleQuoted());
        } else if (char === '"') {
          add('');
          add(readDoubleQuoted());
        } else if (char === '`') {
          problems.push({ line, what: 'backticks; use $( )' });
        } else if (char === '\\') {
          const next = take();
          if (next !== '\n') add(next);
        } else if (char === '#' && word === null) {
          while (at < text.length && text[at] !== '\n') at += 1;
        } else if (/[ \t]/.test(char) || (inTest && /[\n&|;()]/.test(char))) {
          endWord();
        } else if (/[\n;&|]/.test(char)) {
          endCommand();
        } else if (char === '(') {
          const array = word !== null && ASSIGNMENT.test(word);
          endCommand();
          if (noCommands || array) readCommands(true, true);
          else readParentheses();
        } else if (char === ')') {
          if (nested) {
            endCommand();
            return;
          }
          // The end of a case pattern, which is no command.
          command = { line, words: [] };
          word = null;
        } else {
          add(char);
        }
      }
    }
    endCommand();
    if (nested) problems.push({ line, what: 'a parenthesis that never closes' });
  }

  readCommands(false, false);
  return { commands, problems: [...problems, ...commands.flatMap(hiddenCommand)] };
}
