#!/usr/bin/env python3
"""
Overnight briefing agent for a small local LLM (koboldcpp or llama-server, OpenAI-compatible API).

Brief order: world -> tech -> events in Hyderabad -> Japan (news + events).
Plain Python collects and schedules; the LLM only triages and summarizes small chunks.

    python brief.py --test    # tiny, quick run to check that everything works
    python brief.py           # full run
"""
import warnings
warnings.filterwarnings("ignore", message="SOCKS support")  # harmless noise

import datetime as dt
import hashlib
import json
import pathlib
import re
import sqlite3
import subprocess
import sys
import time
from urllib.parse import quote

import feedparser
import httpx
import trafilatura

import weather    # weather.py next to this file: today's forecast, spoken first

# ============================ CONFIG ============================
HOME = pathlib.Path.home()
OUT = HOME / "briefs"                                   # all output + the sqlite db lives here
KCPP_BIN = HOME / "llm" / "koboldcpp-linux-x64"
MODEL = HOME / "llm" / "models" / "Qwen2.5-7B-Instruct-Q4_K_M.gguf"
GPU_LAYERS = 99          # 99 = everything on GPU. Lower it (e.g. 24) if you run out of VRAM
CTX = 4096
PORT = 5001
MANAGE_SERVER = True     # True: this script starts/stops koboldcpp itself
MAX_RUNTIME_H = 5        # stop collecting after this many hours, still write the brief
EVENT_WINDOW_DAYS = 60   # only report events happening within this many days
NAME = ""                # optional, used in the greeting

TECH_FOCUS = ("Linux and open source, robotics, embedded systems, AI and machine learning, "
              "electronics and hardware, major tech industry news")


def gnews(query):
    """Google News RSS search (no API key needed)."""
    return f"https://news.google.com/rss/search?q={quote(query)}&hl=en-IN&gl=IN&ceid=IN:en"


NEWS = {
    "world": dict(
        title="World",
        feeds=[
            "http://feeds.bbci.co.uk/news/world/rss.xml",
            "https://www.aljazeera.com/xml/rss/all.xml",
            "https://www.thehindu.com/news/international/feeder/default.rss",
        ],
        per_feed=8, max_items=24, keep=6, min_score=3, fetch_full=False,
        focus="major world events: conflicts, diplomacy, elections, economy, disasters, big science",
        sentences="3 to 4",
    ),
    "tech": dict(
        title="Tech",
        feeds=[
            "https://hnrss.org/frontpage?points=150",
            "https://feeds.arstechnica.com/arstechnica/index",
            "https://hackaday.com/blog/feed/",
            "https://lwn.net/headlines/rss",
            "https://www.phoronix.com/rss.php",
        ],
        per_feed=10, max_items=40, keep=8, min_score=4, fetch_full=True,
        focus=TECH_FOCUS,
        sentences="5 to 6",
    ),
    "japan": dict(
        title="Japan",
        feeds=[
            "https://www.japantimes.co.jp/feed/",
            gnews("Japan India robotics OR technology OR semiconductor when:7d"),
            gnews("MEXT scholarship India when:30d"),
        ],
        per_feed=8, max_items=16, keep=4, min_score=3, fetch_full=False,
        focus=("Japan: technology, robotics, science, India-Japan relations, "
               "scholarships and study opportunities for international students"),
        sentences="2 to 3",
    ),
}

# Event discovery = web search -> fetch page -> LLM extracts events -> strict validation.
# This is the weakest part of any such system: add hand-picked pages to "pages" for best results.
EVENTS = {
    "hyderabad": dict(
        title="Events in Hyderabad",
        label="FOSS, tech and robotics",
        loc_regex=r"hyderabad|secunderabad|telangana|gachibowli|hitec|online|virtual",
        queries=[
            "FOSS meetup Hyderabad",
            "open source meetup Hyderabad",
            "robotics workshop Hyderabad",
            "hackathon Hyderabad",
            "tech meetup Hyderabad",
            "Linux user group Hyderabad",
        ],
        pages=[
            "https://fossunited.org/events",
            # add event pages you trust: Meetup groups, Luma calendars, college club pages, T-Hub...
        ],
    ),
    "japan": dict(
        title="Japan-related events",
        label="Japan-related",
        loc_regex=r"hyderabad|secunderabad|telangana|india|online|virtual|hybrid",
        queries=[
            "Japan event Hyderabad",
            "Japan Foundation India event",
            "India Japan robotics seminar",
            "Japan scholarship information session India",
        ],
        pages=[],
    ),
}

# ============================ SETUP ============================
API = f"http://127.0.0.1:{PORT}"
TEST = "--test" in sys.argv
TODAY = dt.date.today()
T0 = time.time()
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) overnight-brief/1.0"}

OUT.mkdir(parents=True, exist_ok=True)
db = sqlite3.connect(OUT / "research.db")
db.executescript("""
CREATE TABLE IF NOT EXISTS items(
    id TEXT PRIMARY KEY, section TEXT, url TEXT, title TEXT,
    summary TEXT, score INTEGER, day TEXT);
CREATE TABLE IF NOT EXISTS events(
    id TEXT PRIMARY KEY, bucket TEXT, name TEXT, date TEXT,
    location TEXT, url TEXT, summary TEXT, first_seen TEXT);
""")
client = httpx.Client(headers=UA, timeout=30, follow_redirects=True)


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def sha(s):
    return hashlib.sha1(s.encode()).hexdigest()


def over_deadline():
    return time.time() - T0 > MAX_RUNTIME_H * 3600


# ============================ LLM ============================
def llm(system, user, max_tokens=300):
    for _ in range(3):
        try:
            r = httpx.post(f"{API}/v1/chat/completions", timeout=1200, json={
                "model": "local", "max_tokens": max_tokens, "temperature": 0.2,
                "messages": [{"role": "system", "content": system},
                             {"role": "user", "content": user}]})
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"]
            return re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
        except Exception as e:
            log(f"llm error: {e}; retrying")
            time.sleep(10)
    return ""


def server_up():
    try:
        return httpx.get(f"{API}/api/v1/model", timeout=3).status_code == 200
    except Exception:
        return False


def start_server():
    if server_up():
        log("LLM server already running, leaving it alone")
        return None
    cmd = [str(KCPP_BIN), "--model", str(MODEL), "--host", "127.0.0.1", "--port", str(PORT),
           "--contextsize", str(CTX), "--gpulayers", str(GPU_LAYERS), "--usecublas",
           "--flashattention", "--quiet", "--skiplauncher"]
    log("starting koboldcpp")
    proc = subprocess.Popen(cmd, stdout=open(OUT / "kcpp.log", "w"), stderr=subprocess.STDOUT)
    for _ in range(120):  # up to 10 minutes to load the model
        if server_up():
            log("server ready")
            return proc
        if proc.poll() is not None:
            sys.exit(f"koboldcpp exited early, see {OUT / 'kcpp.log'}")
        time.sleep(5)
    proc.terminate()
    sys.exit("LLM server never came up")


def stop_server(proc):
    if proc:
        proc.terminate()
        try:
            proc.wait(30)
        except subprocess.TimeoutExpired:
            proc.kill()


# ============================ FETCH HELPERS ============================
def clean(html):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html or "")).strip()


def page_text(url, limit):
    try:
        return (trafilatura.extract(client.get(url).text) or "")[:limit]
    except Exception:
        return ""


def fetch_feed(url):
    try:
        return feedparser.parse(client.get(url).content).entries
    except Exception as e:
        log(f"feed failed {url}: {e}")
        return []


def is_recent(entry, hours=36):
    t = entry.get("published_parsed") or entry.get("updated_parsed")
    if not t:
        return True
    when = dt.datetime(*t[:6], tzinfo=dt.timezone.utc)
    return when > dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)


def parse_json(s):
    m = re.search(r"\{.*\}", s, re.S)
    if not m:
        return {}
    try:
        data = json.loads(m.group(0))
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}


# ============================ NEWS ============================
def triage(focus, title, text):
    out = llm(
        f"You triage news for a morning briefing. The reader cares about: {focus}. "
        "Reply with exactly two lines:\nSCORE: <integer 0-10 for relevance and importance>\n"
        "SUMMARY: <1-2 factual sentences using only information in the text; keep company and product names exactly as written>",
        f"Title: {title}\n\n{text}", 120)
    m = re.search(r"SCORE:\s*(\d+)", out)
    s = re.search(r"SUMMARY:\s*(.+)", out, re.S)
    return (min(int(m.group(1)), 10) if m else 0), (s.group(1).strip() if s else "")


def process_news(key, cfg):
    cands = {}
    for feed in cfg["feeds"]:
        for e in fetch_feed(feed)[:cfg["per_feed"]]:
            link = e.get("link")
            if not link or not is_recent(e):
                continue
            iid = sha(link)
            if iid in cands or db.execute("SELECT 1 FROM items WHERE id=?", (iid,)).fetchone():
                continue
            cands[iid] = (link, e.get("title", ""), clean(e.get("summary", "")))
    limit = 3 if TEST else cfg["max_items"]
    log(f"{key}: {len(cands)} new candidates, processing up to {limit}")
    for iid, (link, title, feed_summary) in list(cands.items())[:limit]:
        if over_deadline():
            log("deadline reached, skipping the rest")
            break
        text = ""
        if cfg["fetch_full"] and "news.google.com" not in link:
            text = page_text(link, 3500)
        text = text or feed_summary
        score, summary = triage(cfg["focus"], title, text)
        if summary:
            db.execute("INSERT OR IGNORE INTO items VALUES(?,?,?,?,?,?,?)",
                       (iid, key, link, title, summary, score, str(TODAY)))
            db.commit()


def write_section(cfg, rows):
    if not rows:
        return "Nothing notable."
    bullets = "\n".join(f"- {t}: {s}" for t, _, s, _ in rows)
    return llm("You write the spoken text for a morning news briefing. "
               f"Write {cfg['sentences']} plain sentences, one item per sentence. "
               "Never mix details from different items, and keep company and product names exactly as written. "
               "Use only facts in the items. No markdown, no lists, no URLs, no greeting.", bullets, 300) or bullets


# ============================ EVENTS ============================
def web_search(query, n):
    try:
        from ddgs import DDGS
    except ImportError:
        log("ddgs not installed")
        return []
    for kwargs in ({"region": "in-en"}, {}):          # retry without a region if it finds nothing
        try:
            res = DDGS().text(query, max_results=n, **kwargs)
            if res:
                return res
        except Exception as e:
            log(f"search '{query}' ({kwargs or 'no region'}): {e}")
    return []


def valid_event(ev, text, loc_regex):
    """Strict checks so a small model can't slip hallucinated events into the brief."""
    if not isinstance(ev, dict):
        return None
    try:
        d = dt.date.fromisoformat(str(ev.get("date", "")))
    except ValueError:
        return None
    if not (TODAY <= d <= TODAY + dt.timedelta(days=EVENT_WINDOW_DAYS)):
        return None
    name, loc = str(ev.get("name", "")).strip(), str(ev.get("location", "")).strip()
    if not name or not re.search(loc_regex, f"{loc} {name}", re.I):
        return None
    low = text.lower()
    month_hit = re.search(rf"\b({d:%B}|{d:%b})\b", low, re.I)
    if not (month_hit or d.isoformat() in low):
        return None   # the date's month must actually appear in the source text
    return d


def extract_system():
    return (f"You extract upcoming events from web page text. Today is {TODAY.isoformat()}. "
            'Reply ONLY with JSON: {"events":[{"name":"","date":"YYYY-MM-DD","location":"","summary":""}]}. '
            "Only include events whose date and location are stated in the text. Never guess or "
            'invent anything. If there are none, reply {"events":[]}.')


def extract_events(text):
    """Run the LLM extractor over a page in up to 3 chunks; returns raw (unvalidated) events."""
    found = []
    for i in range(0, min(len(text), 13500), 4500):
        data = parse_json(llm(extract_system(), text[i:i + 4500], 600))
        if isinstance(data.get("events"), list):
            found += data["events"]
    return found


def process_events(bucket, cfg):
    queries = cfg["queries"][:1] if TEST else cfg["queries"]
    pages = {}
    for q in queries:
        for r in web_search(q, 3 if TEST else 6):
            if r.get("href"):
                pages.setdefault(r["href"], r.get("body", ""))
        time.sleep(2)   # be gentle with the search engine
    for u in cfg["pages"]:
        pages.setdefault(u, "")
    log(f"events/{bucket}: {len(pages)} pages to read")
    for url, snippet in pages.items():
        if over_deadline():
            break
        text = page_text(url, 12000) or snippet
        if len(text) < 200:
            log(f"  skipped (almost no text, probably JavaScript-rendered): {url}")
            continue
        found = extract_events(text)
        accepted = 0
        for ev in found:
            d = valid_event(ev, text, cfg["loc_regex"])
            if d:
                eid = sha(f"{bucket}|{str(ev['name']).lower().strip()}|{d}")
                db.execute("INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?,?,?)",
                           (eid, bucket, str(ev["name"]).strip(), d.isoformat(),
                            str(ev.get("location", "")).strip(), url,
                            str(ev.get("summary", "")).strip(), str(TODAY)))
                db.commit()
                accepted += 1
        log(f"  {url}: {len(text)} chars, LLM found {len(found)}, accepted {accepted}")


def debug_page(url):
    """python brief.py --page URL : see what the extractor gets from one page and why events pass or fail."""
    proc = start_server() if MANAGE_SERVER else None
    try:
        text = page_text(url, 12000)
        print(f"fetched {len(text)} chars. First 600:\n{text[:600]}\n---")
        regex = EVENTS["hyderabad"]["loc_regex"]
        for ev in extract_events(text):
            print("ACCEPTED" if valid_event(ev, text, regex) else "REJECTED", ev)
    finally:
        stop_server(proc)


def upcoming(bucket):
    end = TODAY + dt.timedelta(days=EVENT_WINDOW_DAYS)
    return db.execute("SELECT name,date,location,url,summary,first_seen FROM events "
                      "WHERE bucket=? AND date>=? AND date<=? ORDER BY date LIMIT 8",
                      (bucket, TODAY.isoformat(), end.isoformat())).fetchall()


def events_spoken(rows, label):
    if not rows:
        return f"I found no confirmed upcoming {label} events."
    bits = []
    for name, date, loc, *_ in rows[:6]:
        d = dt.date.fromisoformat(date)
        bits.append(f"{d:%A} the {d.day} of {d:%B}, {name}" + (f", in {loc}" if loc else ""))
    return f"Upcoming {label} events: " + "; ".join(bits) + "."


# ============================ BRIEF ============================
def news_rows(key, cfg):
    return db.execute("SELECT title,url,summary,score FROM items WHERE section=? AND day=? "
                      "AND score>=? ORDER BY score DESC LIMIT ?",
                      (key, str(TODAY), cfg["min_score"], cfg["keep"])).fetchall()


def build_brief():
    greeting = f"Good morning{', ' + NAME if NAME else ''}. Here is your brief for {TODAY:%A, %d %B}."
    spoken, md, sections = [greeting], [f"# Brief for {TODAY:%A, %d %B %Y}\n"], {}

    def add_weather():
        try:
            w = weather.get()
            text = weather.spoken(w)
        except Exception as e:                       # never let the weather break the brief
            log(f"weather failed: {e}")
            w, text = None, "I could not fetch the weather this morning."
        spoken.append(f"Weather. {text}")
        md.append(f"## Weather\n{text}\n")
        sections["weather"] = {"title": "Weather", "text": text, "data": w}

    def add_news(key):
        cfg = NEWS[key]
        rows = news_rows(key, cfg)
        text = write_section(cfg, rows)
        spoken.append(f"{cfg['title']}. {text}")
        md.append(f"## {cfg['title']}\n{text}\n" + "".join(f"- [{t}]({u})\n" for t, u, _, _ in rows))
        sections[key] = {"title": cfg["title"], "text": text,
                         "items": [dict(title=t, url=u, summary=s, score=sc) for t, u, s, sc in rows]}

    def add_events(bucket, section_key):
        cfg = EVENTS[bucket]
        rows = upcoming(bucket)
        text = events_spoken(rows, cfg["label"])
        if section_key == "japan":
            spoken[-1] += " " + text          # same paragraph as the Japan news
        else:
            spoken.append(f"{cfg['title']}. {text}")
        md.append(f"## {cfg['title']}\n{text}\n" + "".join(
            f"- **{d}** [{n}]({u}) {('(' + loc + ')') if loc else ''}{' *new*' if fs == str(TODAY) else ''}\n"
            for n, d, loc, u, _, fs in rows))
        sections.setdefault(section_key, {})["events"] = [
            dict(name=n, date=d, location=loc, url=u, summary=s, new=(fs == str(TODAY)))
            for n, d, loc, u, s, fs in rows]
        sections[section_key]["events_text"] = text

    add_weather()
    add_news("world")
    add_news("tech")
    add_events("hyderabad", "hyderabad_events")
    add_news("japan")
    add_events("japan", "japan")

    brief_text = "\n\n".join(spoken)
    payload = {"date": str(TODAY), "spoken": brief_text, "sections": sections}
    blob = json.dumps(payload, indent=2, ensure_ascii=False)
    (OUT / f"{TODAY}.json").write_text(blob)
    (OUT / f"{TODAY}.md").write_text("\n".join(md))
    (OUT / "latest.json").write_text(blob)        # for the dashboard
    (OUT / "latest.txt").write_text(brief_text)   # for the TTS step
    log(f"brief written to {OUT}")


def main():
    proc = start_server() if MANAGE_SERVER else None
    try:
        for key, cfg in NEWS.items():
            process_news(key, cfg)
        for bucket, cfg in EVENTS.items():
            process_events(bucket, cfg)
        build_brief()
    finally:
        stop_server(proc)
        log(f"finished in {(time.time() - T0) / 60:.1f} min")


if __name__ == "__main__":
    if "--page" in sys.argv:
        debug_page(sys.argv[sys.argv.index("--page") + 1])
    else:
        main()
