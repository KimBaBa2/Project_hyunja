using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Hyunja
{
    // These fields are populated by JsonUtility from the read-only /screen socket.
    [Serializable] internal class AugmentOption
    {
        public string id = "", name = "";
    }

    [Serializable] internal class ArenaRules
    {
        public int width = 0, height = 0, maxHp = 0, tickMs = 0;
        public AugmentOption[] augments = Array.Empty<AugmentOption>();
    }

    [Serializable] internal class Welcome
    {
        public string qr = "", url = "";
        public ArenaRules rules = null;
    }

    [Serializable] internal class Fighter
    {
        public int id = 0, x = 0, y = 0, hp = 0, walkFrame = 0;
        public string mode = "", augment = "";
        public bool online = false, outside = false;
    }

    [Serializable] internal class Hit
    {
        public int id = 0, tick = 0, from = 0, to = 0, damage = 0, hp = 0;
    }

    [Serializable] internal class SafeZone
    {
        public float x = 0, y = 0, radius = 0;
        public int startsIn = 0, closesIn = 0;
    }

    [Serializable] internal class Finalist
    {
        public int id = 0, hp = 0;
    }

    [Serializable] internal class RoundResult
    {
        public int winner = 0;
        public string reason = "";
        public Finalist[] finalists = Array.Empty<Finalist>();
    }

    [Serializable] internal class BattleState
    {
        public int tick = 0, count = 0, alive = 0;
        public int required = 0, countdown = 0, bots = 0;
        public bool canJoin = false;
        public string phase = "";
        public SafeZone zone = null;
        public RoundResult result = null;
        public Fighter[] players = Array.Empty<Fighter>();
        public Hit[] hits = Array.Empty<Hit>();
    }

    public sealed class ArenaScreen : MonoBehaviour
    {
        static readonly Color Navy = new Color32(11, 21, 39, 255);
        static readonly Color Panel = new Color32(21, 39, 65, 255);
        static readonly Color Grid = new Color32(34, 57, 83, 255);
        static readonly Color Mint = new Color32(89, 227, 186, 255);
        static readonly Color Gold = new Color32(255, 211, 128, 255);
        static readonly Color Red = new Color32(255, 151, 118, 255);
        static readonly Color Blue = new Color32(149, 199, 255, 255);
        static readonly Color Dim = new Color32(164, 184, 207, 255);

        ArenaFeed feed;
        Welcome room;
        BattleState state;
        Texture2D qr, sage, attack;
        const float SlashSeconds = 0.3f;
        readonly List<(Vector2 center, float angle, double start)> slashes = new();
        readonly Dictionary<int, Vector2> fighters = new();
        GUIStyle text;
        Font font;
        bool connected;
        bool previousRunInBackground;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
        static void Install()
        {
            SceneManager.sceneLoaded -= LoadScreen;
            SceneManager.sceneLoaded += LoadScreen;
        }

        static void LoadScreen(Scene scene, LoadSceneMode mode)
        {
            if (scene.path != "Assets/Scenes/SampleScene.unity" || FindAnyObjectByType<ArenaScreen>()) return;
            var root = new GameObject("Hyunja - Arena Screen");
            SceneManager.MoveGameObjectToScene(root, scene);
            root.AddComponent<ArenaScreen>();
        }

        static Texture2D LoadSheet(string name)
        {
            var sheet = Resources.Load<TextAsset>(name);
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false) { filterMode = FilterMode.Point };
            ImageConversion.LoadImage(texture, sheet.bytes, true);
            return texture;
        }

        void OnEnable()
        {
            previousRunInBackground = Application.runInBackground;
            Application.runInBackground = true;
            sage = LoadSheet("Sage.png");
            attack = LoadSheet("Attack.png");
            feed = new ArenaFeed(new Uri("ws://127.0.0.1:8788/screen"));
            font = Font.CreateDynamicFontFromOSFont(new[] {"Malgun Gothic", "Apple SD Gothic Neo", "Arial"}, 20);
        }

        void OnDisable()
        {
            feed?.Dispose();
            feed = null;
            if (sage) Destroy(sage);
            if (attack) Destroy(attack);
            slashes.Clear();
            if (qr) Destroy(qr);
            if (font) Destroy(font);
            text = null;
            state = null;
            room = null;
            connected = false;
            Application.runInBackground = previousRunInBackground;
        }

        void Update()
        {
            // A hidden Game view can stop repainting while snapshots keep arriving.
            double now = Time.unscaledTimeAsDouble;
            for (int i = slashes.Count - 1; i >= 0; i--)
                if (now - slashes[i].start >= SlashSeconds) slashes.RemoveAt(i);

            connected = feed.Read(out string greeting, out string frame);
            if (!connected) return;
            if (greeting != null)
            {
                state = null;
                slashes.Clear();
                room = JsonUtility.FromJson<Welcome>(greeting);
                if (qr) Destroy(qr);
                qr = new Texture2D(2, 2, TextureFormat.RGBA32, false) { filterMode = FilterMode.Point };
                ImageConversion.LoadImage(qr, Convert.FromBase64String(room.qr), true);
            }
            if (frame != null)
            {
                var next = JsonUtility.FromJson<BattleState>(frame);
                UpdateSlashes(next);
                state = next;
            }
        }

        void UpdateSlashes(BattleState next)
        {
            // The first snapshot after a welcome includes history from before we connected.
            if (state == null || next.phase != "battle")
            {
                slashes.Clear();
                return;
            }
            int previousId = state.hits.Length == 0 ? 0 : state.hits[^1].id;
            if (next.hits.Length == 0 || next.hits[^1].id <= previousId) return;
            fighters.Clear();
            foreach (var p in next.players)
                fighters[p.id] = new Vector2(960f * p.x / room.rules.width, 600f * p.y / room.rules.height);

            double now = Time.unscaledTimeAsDouble;
            foreach (var hit in next.hits)
            {
                if (hit.from == 0 || hit.id <= previousId || hit.tick <= state.tick) continue;
                float age = (next.tick - hit.tick) * room.rules.tickMs / 1000f;
                if (age >= SlashSeconds || !fighters.TryGetValue(hit.from, out var from) ||
                    !fighters.TryGetValue(hit.to, out var to)) continue;
                Vector2 delta = to - from;
                float angle = delta == Vector2.zero ? (hit.from < hit.to ? 0 : 180) :
                    Mathf.Atan2(delta.y, delta.x) * Mathf.Rad2Deg;
                slashes.Add(((from + to) * 0.5f, angle, now - age));
            }
        }

        void DrawSlashes(float size)
        {
            if (slashes.Count == 0) return;
            double now = Time.unscaledTimeAsDouble;
            int frames = attack.width / attack.height;
            var rect = new Rect(-size / 2, -size / 2, size, size);
            var matrix = GUI.matrix;
            for (int i = slashes.Count - 1; i >= 0; i--)
            {
                var slash = slashes[i];
                int index = (int)((now - slash.start) * frames / SlashSeconds);
                var position = new Vector3(68 + slash.center.x, 215 + slash.center.y, 0);
                GUI.matrix = matrix * Matrix4x4.TRS(position, Quaternion.Euler(0, 0, slash.angle), Vector3.one);
                GUI.DrawTextureWithTexCoords(rect, attack, new Rect(index / (float)frames, 0, 1f / frames, 1));
            }
            GUI.matrix = matrix;
        }

        static void Box(float x, float y, float w, float h, Color color)
        {
            GUI.color = color;
            GUI.DrawTexture(new Rect(x, y, w, h), Texture2D.whiteTexture);
            GUI.color = Color.white;
        }

        void Label(float x, float y, float width, string value, int size, Color color,
                   TextAnchor align = TextAnchor.MiddleLeft)
        {
            text.fontSize = size;
            text.normal.textColor = color;
            text.alignment = align;
            GUI.Label(new Rect(x, y, width, size + 14), value, text);
        }

        void OnGUI()
        {
            if (Event.current.type != EventType.Repaint) return;
            text ??= new GUIStyle(GUI.skin.label) { font = font, fontStyle = FontStyle.Bold };
            var saved = GUI.matrix;
            var previousColor = GUI.color;
            float s = Mathf.Min(Screen.width / 1440f, Screen.height / 900f);
            GUI.matrix = Matrix4x4.TRS(new Vector3((Screen.width - 1440*s)/2, (Screen.height - 900*s)/2, 0),
                Quaternion.identity, new Vector3(s,s,1));
            Box(-1440, -900, 4320, 2700, Navy);
            Label(46, 26, 300, "공용 전장", 17, Mint);
            Label(44, 57, 800, "현자 배틀로얄", 43, Color.white);
            if (!connected || state == null || room == null)
            {
                Label(0, 390, 1440, "서버에 연결하는 중", 32, Gold, TextAnchor.MiddleCenter);
                Label(0, 450, 1440, "개발 PC에서 전투 서버를 실행하세요.", 21, Dim, TextAnchor.MiddleCenter);
            }
            else DrawBattle();
            GUI.color = previousColor;
            GUI.matrix = saved;
        }

        void DrawZone()
        {
            var zone = state.zone;
            string status = state.phase == "waiting" ? "참가 대기" :
                state.phase == "countdown" ? "참가 완료 · 전략을 선택하세요" :
                zone.radius <= 0 ? "안전 구역 폐쇄 · 지속 피해" :
                zone.startsIn > 0 ? $"안전 구역 축소 {zone.startsIn}초 전" :
                $"안전 구역 축소 중 · 폐쇄까지 {zone.closesIn}초";
            if (state.phase != "finished")
                Label(318, 162, 460, status, 17, zone.radius > 0 ? Mint : Red, TextAnchor.MiddleCenter);

            Box(68, 215, 960, 600, new Color32(71, 45, 61, 255));
            if (zone.radius <= 0) return;
            float x = 68 + 960f * zone.x / room.rules.width;
            float y = 215 + 600f * zone.y / room.rules.height;
            float radius = zone.radius * 960f / room.rules.width;
            var bounds = new Rect(x - radius, y - radius, radius * 2, radius * 2);
            GUI.DrawTexture(bounds, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, Panel, 0, radius);
            GUI.DrawTexture(bounds, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, Mint, 3, radius);
        }

        void DrawResult()
        {
            var result = state.result;
            string title = result.winner == 0 ? "무승부" : $"현자 #{result.winner} 우승";
            string reason = result.reason == "survivor" ? "마지막까지 살아남은 현자입니다" :
                result.reason == "draw" ? "동시 탈락 · 직전 최고 체력 동률" : "동시 탈락 · 직전 체력으로 결정";
            Box(180, 373, 736, 274, Navy);
            Label(180, 399, 736, "경기 종료", 19, Mint, TextAnchor.MiddleCenter);
            Label(180, 447, 736, title, 46, Gold, TextAnchor.MiddleCenter);
            Label(180, 521, 736, reason, 22, Color.white, TextAnchor.MiddleCenter);
            if (result.finalists.Length == 0) return;
            string values = "탈락 직전 체력";
            for (int i = 0; i < Mathf.Min(3, result.finalists.Length); i++)
            {
                var fighter = result.finalists[i];
                values += $"     #{fighter.id}  {fighter.hp}";
            }
            if (result.finalists.Length > 3) values += $"  외 {result.finalists.Length - 3}명";
            Label(180, 570, 736, values, 20, Dim, TextAnchor.MiddleCenter);
        }

        void DrawBattle()
        {
            bool waiting = state.phase == "waiting";
            bool starting = state.phase == "countdown";
            string count = waiting && state.required > 2 ? $"참가  {state.count} / {state.required}명" :
                $"생존  {state.alive} / {state.count}명";
            string detail = state.bots > 0 ? $"봇 {state.bots}명 포함" : "연결됨";
            Label(875, 63, 520, $"{count}    ·    {detail}", 24, Mint, TextAnchor.MiddleRight);
            Box(44, 150, 1008, 700, Panel);
            Label(67, 162, 440, $"진행 {state.tick * room.rules.tickMs / 1000}초", 17, Dim);
            Label(824, 162, 70, "공격", 17, Red);
            Label(900, 162, 70, "수비", 17, Mint);
            Label(976, 162, 70, "회피", 17, Blue);
            DrawZone();
            for (int x = 0; x <= 960; x += 80) Box(68 + x, 215, 1, 600, Grid);
            for (int y = 0; y <= 600; y += 60) Box(68, 215 + y, 960, 1, Grid);

            bool crowded = state.alive > 16;
            DrawSlashes(crowded ? 30 : 57);
            int augmented = 0;
            foreach (var p in state.players)
            {
                if (p.hp <= 0) continue;
                bool hasAugment = !string.IsNullOrEmpty(p.augment);
                if (hasAugment) augmented++;
                float x = 68 + 960f * p.x / room.rules.width;
                float y = 215 + 600f * p.y / room.rules.height;
                Color color = p.outside ? Gold : p.mode == "attack" ? Red : p.mode == "guard" ? Mint : Blue;
                string mode = p.outside ? "복귀" : p.mode == "attack" ? "공격" : p.mode == "guard" ? "수비" : "회피";
                int r = crowded ? 10 : 19;
                if (!crowded)
                {
                    foreach (var hit in state.hits)
                    {
                        if (hit.from != 0 || hit.to != p.id || state.tick - hit.tick > 6) continue;
                        GUI.DrawTexture(new Rect(x-r-3, y-r-3, r*2+6, r*2+6), Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, Gold, 2, 4);
                        break;
                    }
                }
                GUI.DrawTextureWithTexCoords(new Rect(x-r, y-r, 2*r, 2*r), sage,
                    new Rect(p.walkFrame / 6f, 0, 1f / 6f, 1));
                if (crowded && hasAugment) Box(x+r-4, y-r, 5, 5, Gold);
                Box(x-r-4, y-r-10, 2*r+8, 5, Navy);
                Box(x-r-4, y-r-10, (2*r+8)*p.hp / (float)room.rules.maxHp, 5, color);
                int size = crowded ? 10 : 15;
                float labelY = y-r-21-size/2f-7;
                Label(x-30, labelY, 60, "#" + p.id, size, Color.white, TextAnchor.MiddleCenter);
                if (!crowded)
                {
                    Label(x-40, y-71, 80, p.hp.ToString(), 14, color, TextAnchor.MiddleCenter);
                    Label(x-50, y+19, 100, p.online ? mode : mode + "·자동", 15, color, TextAnchor.MiddleCenter);
                    if (hasAugment)
                    {
                        foreach (var option in room.rules.augments)
                        {
                            if (option.id != p.augment) continue;
                            Label(x-38, y+41, 76, option.name, 15, Gold, TextAnchor.MiddleCenter);
                            break;
                        }
                    }
                }
            }
            Label(188, 162, 130, $"증강 {augmented}명", 17, Gold);
            bool finished = state.phase == "finished";
            if (waiting || starting)
            {
                string notice = starting ? $"전투 시작까지 {state.countdown}초" :
                    state.required > 2 ? $"{state.required - state.count}명 더 모이면 시작합니다" :
                    "두 명이 모이면 전투가 시작됩니다";
                Box(340, 292, 416, 70, Navy);
                Label(340, 307, 416, notice, 23, Gold, TextAnchor.MiddleCenter);
            }
            if (finished) DrawResult();
            Box(1076, 150, 320, 480, Panel);
            if (state.canJoin)
            {
                GUI.DrawTexture(new Rect(1102, 195, 268, 268), qr, ScaleMode.ScaleToFit);
                bool internet = room.url.StartsWith("https://", StringComparison.Ordinal);
                Label(1076, 490, 320, internet ? "QR로 참가" : "이 PC에서만 접속 가능", 21, Gold, TextAnchor.MiddleCenter);
                Label(1076, 536, 320, "휴대폰으로 전략을 선택하세요", 16, Dim, TextAnchor.MiddleCenter);
            }
            else
            {
                Label(1076, 302, 320, finished ? "경기 종료" : "참가 마감", 18, Mint, TextAnchor.MiddleCenter);
                Label(1076, 350, 320, finished ? $"{state.count}명 참가" : $"{state.alive}명 생존",
                    28, Gold, TextAnchor.MiddleCenter);
                Label(1076, 422, 320, finished ? "서버 창에서 N 입력 후 Enter" :
                    state.alive == state.count ? "전략과 증강을 선택하세요" : "탈락자는 관전 대상을 선택하세요",
                    16, Dim, TextAnchor.MiddleCenter);
            }
            Box(1076, 652, 320, 198, Panel);
            Label(1098, 667, 275, "최근 전투", 18, Mint);
            if (state.hits.Length == 0) Label(1098, 714, 275, "최근 타격이 없습니다", 16, Dim);
            for (int i = 0; i < Mathf.Min(3,state.hits.Length); i++)
            {
                var h = state.hits[state.hits.Length-1-i];
                string source = h.from == 0 ? "구역" : h.from.ToString();
                int row = 708 + i*37;
                Label(1098, row, 62, $"#{h.id}", 15, Color.white);
                Label(1160, row, 94, $"{source} → {h.to}", 15, Color.white);
                Label(1254, row, 46, $"−{h.damage}", 15, Color.white, TextAnchor.MiddleRight);
                Label(1300, row, 76, $"체력 {h.hp}", 15, Color.white, TextAnchor.MiddleRight);
            }
        }
    }
}
