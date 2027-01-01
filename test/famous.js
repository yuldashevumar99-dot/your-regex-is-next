// Regexes with a history, all of them fixed today. Then the smallest example of every kind.

export const SLOW = {
  'Cloudflare, July 2019: one firewall rule took down half the websites you know':
    [String.raw`(?:(?:\"|'|\]|\}|\\|\d|(?:nan|infinity|true|false|null|undefined|symbol|math)|\`|\-|\+)+[)]*;?((?:\s|-|~|!|{}|\|\||\+)*.*(?:.*=.*)))`, ''],
  'Stack Overflow, July 2016: one post with 20,000 spaces': [String.raw`^[\s\u200c]+|[\s\u200c]+$`, 'g'],
  'semver-regex, CVE-2021-43307': [String.raw`(?:(?<=^v?|\sv?)(?:(?:0|[1-9]\d{0,9})\.){2}(?:0|[1-9]\d{0,9})(?:-(?:0|[1-9]\d*?|[\da-z-]*?[a-z-][\da-z-]*?){0,100}(?:\.(?:0|[1-9]\d*?|[\da-z-]*?[a-z-][\da-z-]*?))*?){0,100}(?:\+[\da-z-]+?(?:\.[\da-z-]+?)*?){0,100}\b){1,200}`, 'gi'],
  'terminal-kit, CVE-2021-4306: only slow when it replaces everything': [String.raw`\^\[[^\]]*]|\^(.)`, 'g'],
  'trim, CVE-2020-7753': [String.raw`^\s*|\s*$`, 'g'],
  'The name check everybody copies': [String.raw`^(\w+\s?)*$`, ''],
  'The email check everybody copies': [String.raw`^([a-zA-Z0-9_\.\-])+\@(([a-zA-Z0-9\-])+\.)+([a-zA-Z0-9]{2,4})+$`, ''],
  'The textbook one': ['^(a+)+$', ''],
  'Two ways to read one letter': ['^(a|a)*$', ''],
  'Two ways to read two letters': ['^(a|aa)+$', ''],
  'Hidden behind a lookahead': ['^(?=(a+)+b)a', ''],
  'Hidden behind a backreference': [String.raw`^(?:(a)\1?)+$`, ''],
  'Only with the i flag': ['^(a|A)*$', 'i'],
  'The shortest way round ends well, a longer one does not': [String.raw`^(?:<[^>]*>|[^\\]|\\.)*?>`, ''],
  'A loop that ends, but too late': [String.raw`^(?:\(.*?\)|.){0,40}$`, ''],
  'A backreference to nothing': [String.raw`^(?:x[^"]+(?:=(")?[^"]*\1)?)*$`, ''],
  'Only with a foreign letter in the text': [String.raw`\s+год`, ''],
  'The same, but exponential': [String.raw`^(\w+\s?)*ё$`, ''],
};

export const FINE = {
  'a year': [String.raw`^\d{4}$`, ''],
  'one loop': ['^[a-z]+$', 'i'],
  'two loops that share nothing': [String.raw`^[a-z]+\d+$`, ''],
  'a list with a comma between': ['^[a-z]+(?:,[a-z]+)*$', ''],
  'the name check, repaired': [String.raw`^\w+(?:\s\w+)*$`, ''],
  'two ways, but not with the same text': ['^(?:a|b)*$', ''],
  'without the i flag': ['^(a|A)*$', ''],
  'a loop that can never fail': ['(a+)+', ''],
  'a date': [String.raw`^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$`, ''],
  'two ways, but not often enough': ['^(a|a){0,20}$', ''],
  'a long loop that ends': [String.raw`\[[^\]]{0,1000}\]`, ''],
  'no loop at all': ['hello', ''],
  'nothing': ['(?:)', ''],
};
