// Every locale must use exactly the English keys and placeholders. The same
// check rejects English keys that no source file references.
import { runI18nCheck } from './i18n-check.ts';

const result = runI18nCheck();
if (result.problems.length > 0) {
  for (const problem of result.problems) console.error(problem);
  console.error(`${result.problems.length} problem(s) in translations`);
  process.exit(1);
}
console.log(`Translations OK: ${result.locales} locales, ${result.keys} keys`);
