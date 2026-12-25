"""Rebuild data/extended.txt from WordNet + a word-frequency list.

usage: python3 scripts/build-words.py WORDNET_DICT_DIR FREQ_FILE BLOCKLIST_FILE

Sources: WordNet 3.1 (wordnetcode.princeton.edu), hermitdave/FrequencyWords
en_50k.txt, LDNOOBW "en" list. Only needed if you want to change the filters.
"""
import re, sys, pathlib

wn, freq, block = map(pathlib.Path, sys.argv[1:4])
data = pathlib.Path(__file__).resolve().parent.parent / 'data'
rank = {l.split()[0]: i for i, l in enumerate(open(freq, encoding='utf8'))}
blocked = {l.strip().lower() for l in open(block, encoding='utf8')}
blocked |= set('''semen genitals uterus ovary ovaries tampon nipple nipples ganja ketamine harem penis vagina
vulva scrotum testicle testicles anus rectum groin crotch buttock buttocks bosom breast breasts bust womb cervix
prostate foreskin placenta fetus embryo feces urine turd heroin cocaine opium morphine marijuana hashish cannabis
meth crack dope weed joint reefer noose gallows brothel whorehouse bordello condom diaphragm contraceptive
suppository enema gun-room bastard cock tit tits booby ass arse butt fanny snatch pussy hooker slave swastika
crucifix gook coolie guillotine speed acid ecstasy speedball lsd drug drugs narcotic pecker prick dick
bitch corpse carcass cadaver bidet thong lingerie g-string sex sexual urinal stool bugger dyke fag faggot
strangler torture privates member loins bowel bowels colon asshole'''.split())
propers = {l.strip().lower() for l in open('/usr/share/dict/propernames')} if pathlib.Path('/usr/share/dict/propernames').exists() else set()

def lemmas(pos):
    return {l.split(' ')[0] for l in open(wn / f'index.{pos}', encoding='latin1') if l[0] != ' '}

not_nouns = lemmas('adj') | lemmas('adv')
KINDS = {5: 'animal', 6: 'artifact', 8: 'body', 13: 'food', 17: 'object', 19: 'phenomenon', 20: 'plant'}
synsets = {}
for l in open(wn / 'data.noun', encoding='latin1'):
    if l[0] != ' ':
        p = l.split(' ')
        synsets[p[0]] = (int(p[1]), [p[4 + 2 * i] for i in range(int(p[3], 16))])

core = {re.sub(r'[^a-z]', '', w.lower()) for l in open(data / 'core.txt') if l[0] != '#' for w in l.split(',')}
out = []
for l in open(wn / 'index.noun', encoding='latin1'):
    if l[0] == ' ':
        continue
    p = l.split()
    w = p[0]
    lex, names = synsets[p[-int(p[2])]]       # most common sense only
    if lex not in KINDS or w not in names or not re.fullmatch(r'[a-z]+(_[a-z]+)?', w):
        continue
    parts = w.split('_')
    if min(map(len, parts)) < 3 or len(w) > 20 or w in not_nouns or w in propers:
        continue
    if any(x in blocked or x.rstrip('s') in blocked for x in parts) or w.replace('_', ' ') in blocked:
        continue
    if re.sub('_', '', w) in core or re.sub('_', '', w).rstrip('s') in core:
        continue
    r = max(rank.get(x, 10**6) for x in parts)
    if len(parts) == 1 and r < 30000 or len(parts) == 2 and KINDS[lex] in ('artifact', 'food') and r < 7000:
        out.append(w.replace('_', ' '))
out = sorted(set(out))
(data / 'extended.txt').write_text('\n'.join(out) + '\n')
print(len(out), 'extended words;', len(core), 'core words')
