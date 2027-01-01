<img src="page/wall.svg" width="100%" alt="A wall of star tiles that turn one by one. The orange one sends a text, and for two seconds nothing moves.">

# Your regex is next

It finds the regex that can freeze your server, and shows you the text that does it.

**[Try it in your browser](https://yuldashevumar99-dot.github.io/your-regex-is-next/)**. Nothing you paste leaves the page.

Every star up there is a visitor. A star turns when the server answers. The orange one types 28 characters into a name field that checks with `/^(\w+\s?)*$/`, and nobody gets an answer until that regex is done. On the page you can do this for real.

## Check your code

```
npx github:yuldashevumar99-dot/your-regex-is-next src
```

```
src/validate.js:1:30
  /^(\w+\s?)*$/
    ^^^^^^^^^
  29 characters freeze it for a second. 45: 18 hours.
  Proof: 27 characters took 345 ms on this computer.
  "a".repeat(28) + "-"

Read 4 regexes in 1 file. 1 can freeze.
```

It reads JavaScript and TypeScript and needs nothing but Node.js 20 or newer. For each regex that looks bad, it works out a text, fires it at your own Node.js and takes the time. A regex that doesn't get stuck isn't in the list.

| Option | What it does |
|:--|:--|
| `--length n` | The longest text a stranger can send you. Default: 100,000 characters. What needs more than that isn't reported. |
| `--json` | The same as JSON |
| `--github` | The same as comments on a pull request |
| `--no-proof` | Only count, don't fire. Faster, less exact. |

It leaves with 1 if something can freeze, and with 0 if nothing can.

## Check every pull request

```yaml
- uses: actions/checkout@v7
- uses: yuldashevumar99-dot/your-regex-is-next@v1
  with:
    path: src
```

## How good is it?

I gave 3,000 random regexes from the 21,385 most used npm packages to this tool and to [recheck](https://github.com/makenowjust-labs/recheck) 5.0.0, the best checker I know. They gave the same answer for 2,993. I picked the regexes after the tool was finished, so it couldn't learn from them.

Then the test that counts: who has a text of at most 100,000 characters that really freezes Node.js for a second?

| | Froze |
|:--|--:|
| This tool | 523 |
| recheck | 497 |
| Either one | 530 |

So more than one regex in six. Most of them need tens of thousands of characters, and many will never see a stranger's text. 12 need fewer than 100.

The rule is mine, and recheck wasn't built for it. The regexes aren't in this repo, because some of them still aren't fixed.

It finds the old bugs too. GitHub lists 277 fixed npm bugs of this kind. In 173 of them the fix changed a regex that is written in the code, and the tool finds 163. In the other 10, recheck finds nothing slow either. [Here's the list](bench/known.tsv).

## How it works

1. **Read the regex** and draw a map: which character can come after which, and in how many ways.
2. **Look for trouble on the map.** Either one text can go round the same loop in two ways, and every round doubles the work. Or two loops can share the same text, and every place to split it has to be tried.
3. **Work out the ending.** A loop only gets stuck if the match fails in the end. So it follows all ways at once until it finds the letters that kill every one of them.
4. **Count.** It has its own small regex engine that counts steps instead of taking the time, so the answer is the same on every computer. Then it doubles the text. If the growth is as steep as before, it takes a long text to freeze it. If it's twice as steep, 30 characters can be enough. A test compares this engine with the real one on 40,000 random regexes and texts.
5. **Fire.** Counting is a theory. The text goes to the real engine, with a stopwatch. That engine has tricks of its own. It knows that Latin letters can never match `[а-я]` and gives up at once, so the text gets one `ж`.

## What it can't do

- **Regexes built while the program runs**, like `new RegExp(input)`. It only counts them. If a stranger can type into one of those, you have a bigger problem than a slow regex.
- **Promise anything.** "I found no way to freeze it" means it tried and failed.
- **Other languages.** Python and Java have the same disease, but their engines aren't the same.

## Use it from code

```js
import { check } from 'your-regex-is-next';

check('^(a+)+$');
// { verdict: 'exponential', length: 30, attack: { prefix: '', pump: 'a', suffix: '0' }, ... }
```

`verdict` is `exponential`, `polynomial`, `fine` or `unknown`. `length` is about how many characters freeze it for a second.

## Credits

Built with AI coding agents. The idea of proving a slow regex with a text that freezes it isn't mine, [recheck](https://github.com/makenowjust-labs/recheck) has done it for years. The fonts on the page are [Anybody](https://github.com/Etcetera-Type-Co/Anybody), [Atkinson Hyperlegible Next](https://github.com/googlefonts/atkinson-hyperlegible-next) and [Martian Mono](https://github.com/evilmartians/mono), all under the [Open Font License](page/fonts/OFL.txt).

My first CVE was a slow regex. [Here's how that one worked](https://github.com/yuldashevumar99-dot/advisories/blob/main/pangolin-regex-freeze.md).
