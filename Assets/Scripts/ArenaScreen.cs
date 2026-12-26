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
        public float reach, width;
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
        public string mode = "", augment = "", nickname = "";
        public int aim = -1, stunUntil = 0;
        public bool spraying;
        public bool online = false;
    }

    [Serializable] internal class Hazard
    {
        public int id, batch, start, due;
        public float x, y, radius, endX, endY, travel;
        public string kind = "";
    }

    [Serializable] internal class Hit
    {
        public string kind = "";
        public int id = 0, tick = 0, from = 0, to = 0, damage = 0, hp = 0;
    }

    [Serializable] internal class Finalist
    {
        public int id = 0, hp = 0;
    }

    [Serializable] internal class RoundResult
    {
        public int winner = 0;
        public string reason = "", nickname = "", victoryLine = "";
        public Finalist[] finalists = Array.Empty<Finalist>();
    }

    [Serializable] internal class LobbyMember
    {
        public int id = 0;
        public string nickname = "";
        public bool online = false;
    }

    [Serializable] internal class BattleState
    {
        public int tick = 0, count = 0, alive = 0;
        public int required = 0, bots = 0;
        public int remaining = 0, entering = 0, spectators = 0;
        public LobbyMember[] roster = Array.Empty<LobbyMember>();
        public string notice = "";
        public bool canJoin = false;
        public string phase = "";
        public RoundResult result = null;
        public Fighter[] players = Array.Empty<Fighter>();
        public Hit[] hits = Array.Empty<Hit>();
        public Hazard[] hazards = Array.Empty<Hazard>();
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
        double arrived;
        Texture2D qr, sage, attack;
        const float SlashSeconds = 0.3f;
        readonly List<(Vector2 center, float angle, double start)> slashes = new();
        readonly Dictionary<int, Fighter> fighters = new();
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
                arrived = now;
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
                fighters[p.id] = p;

            double now = Time.unscaledTimeAsDouble;
            foreach (var hit in next.hits)
            {
                if (hit.from == 0 || hit.id <= previousId || hit.tick <= state.tick) continue;
                float age = (next.tick - hit.tick) * room.rules.tickMs / 1000f;
                if (age >= SlashSeconds || !fighters.TryGetValue(hit.from, out var from) ||
                    !fighters.TryGetValue(hit.to, out var to)) continue;
                if (from.augment != "hwasan") continue;
                Vector2 start = Position(from), end = Position(to);
                Vector2 delta = end - start;
                float angle = delta == Vector2.zero ? (hit.from < hit.to ? 0 : 180) :
                    Mathf.Atan2(delta.y, delta.x) * Mathf.Rad2Deg;
                slashes.Add(((start + end) * 0.5f, angle, now - age));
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
            text ??= new GUIStyle(GUI.skin.label) { font = font, fontStyle = FontStyle.Bold, richText = false };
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
            else if (state.phase == "waiting" || state.phase == "countdown") DrawLobby();
            else DrawBattle();
            GUI.color = previousColor;
            GUI.matrix = saved;
        }

        void DrawLobby()
        {
            bool counting = state.phase == "countdown";
            string total = state.required > 2 ? $"{state.count} / {state.required}" : state.count.ToString();
            Label(810, 63, 586, $"참가 확정  {total}명    ·    입력 중  {state.entering}명",
                24, Mint, TextAnchor.MiddleRight);
            Box(44, 150, 1008, 700, Panel);
            Label(80, 178, 930, counting ? $"문파 선택 {state.remaining}초 전" : "참가자 명단",
                36, counting ? Gold : Color.white);
            string hint = counting ? "신규 참가 마감  ·  닉네임과 승리 대사 입력을 마쳐 주세요." :
                !string.IsNullOrEmpty(state.notice) ? state.notice :
                state.count < state.required ? $"참가자가 {state.required}명 이상 모이면 진행자가 시작할 수 있습니다." :
                "모두 모이면 진행자가 PC 브라우저에서 게임 시작을 누릅니다.";
            Label(82, 240, 920, hint, 19, Dim);
            const int pageSize = 27;
            int pages = Mathf.Max(1, (state.roster.Length + pageSize - 1) / pageSize);
            int page = Mathf.FloorToInt(Time.unscaledTime / 4) % pages;
            if (pages > 1) Label(850, 190, 160, $"{page + 1} / {pages}", 18, Dim, TextAnchor.MiddleRight);
            if (state.roster.Length == 0)
                Label(68, 475, 960, state.bots > 0 ? $"봇 {state.bots}명 준비 완료" : "아직 참가자가 없습니다", 23, Dim, TextAnchor.MiddleCenter);
            for (int i = 0; i < pageSize && page * pageSize + i < state.roster.Length; i++)
            {
                var member = state.roster[page * pageSize + i];
                int x = 80 + (i % 3) * 316;
                int y = 302 + (i / 3) * 58;
                Box(x, y, 302, 48, Navy);
                Label(x + 12, y + 9, 60, "#" + member.id, 15, Mint);
                Label(x + 60, y + 8, 235, member.nickname + (member.online ? "" : " · 자동"),
                    16, member.online ? Color.white : Gold);
            }
            DrawInvite();
            Box(1076, 652, 320, 198, Panel);
            Label(1076, 700, 320, $"관전 {state.spectators}명", 22, Mint, TextAnchor.MiddleCenter);
            Label(1076, 756, 320,
                state.bots > 0 ? $"봇 {state.bots}명 포함" : counting ? "곧 문파를 선택합니다" : "승리 대사는 선택 사항입니다",
                17, Dim, TextAnchor.MiddleCenter);
        }

        void DrawInvite()
        {
            Box(1076, 150, 320, 480, Panel);
            if (state.phase == "finished")
            {
                Label(1076, 302, 320, "경기 종료", 18, Mint, TextAnchor.MiddleCenter);
                Label(1076, 350, 320, $"{state.count}명 참가", 28, Gold, TextAnchor.MiddleCenter);
                Label(1076, 422, 320, "서버 창에서 N 입력 후 Enter", 16, Dim, TextAnchor.MiddleCenter);
                return;
            }
            GUI.DrawTexture(new Rect(1102, 195, 268, 268), qr, ScaleMode.ScaleToFit);
            bool internet = room.url.StartsWith("https://", StringComparison.Ordinal);
            string action = state.canJoin ? "참가하기" : "관전하기";
            Label(1076, 490, 320, (internet ? "QR로 " : "이 PC에서 ") + action,
                21, Gold, TextAnchor.MiddleCenter);
            Label(1076, 536, 320, state.canJoin ? "닉네임을 입력하면 자동 참가" : "휴대폰에서 생존자를 선택하세요",
                16, Dim, TextAnchor.MiddleCenter);
            if (state.phase == "battle")
                Label(1076, 575, 320, $"관전 {state.spectators}명", 16, Mint, TextAnchor.MiddleCenter);
        }

        void DrawResult()
        {
            var result = state.result;
            string title = result.winner == 0 ? "무승부" : $"{result.nickname} #{result.winner} 우승";
            string reason = result.reason == "survivor" ? "마지막까지 살아남은 현자입니다" :
                result.reason == "draw" ? "동시 탈락 · 직전 최고 체력 동률" : "동시 탈락 · 직전 체력으로 결정";
            Box(108, 312, 880, 396, Navy);
            Label(108, 342, 880, "경기 종료", 19, Mint, TextAnchor.MiddleCenter);
            Label(108, 396, 880, title, 39, Gold, TextAnchor.MiddleCenter);
            bool hasLine = !string.IsNullOrEmpty(result.victoryLine);
            if (hasLine)
            {
                text.fontSize = 24;
                text.normal.textColor = Color.white;
                text.wordWrap = true;
                GUI.Label(new Rect(142, 460, 812, 122), "“" + result.victoryLine + "”", text);
                text.wordWrap = false;
            }
            Label(108, hasLine ? 590 : 507, 880, reason, 22, Color.white, TextAnchor.MiddleCenter);
            if (result.finalists.Length == 0) return;
            string values = "탈락 직전 체력";
            for (int i = 0; i < Mathf.Min(3, result.finalists.Length); i++)
            {
                var fighter = result.finalists[i];
                values += $"     #{fighter.id}  {fighter.hp}";
            }
            if (result.finalists.Length > 3) values += $"  외 {result.finalists.Length - 3}명";
            Label(180, hasLine ? 642 : 568, 736, values, 20, Dim, TextAnchor.MiddleCenter);
        }

        Vector2 Position(Fighter p) => new Vector2(960f * p.x / room.rules.width, 600f * p.y / room.rules.height);

        void DrawAttackAreas(bool crowded)
        {
            var matrix = GUI.matrix;
            float scale = 960f / room.rules.width;
            GUI.BeginGroup(new Rect(68, 215, 960, 600));
            var groupMatrix = GUI.matrix;
            foreach (var p in state.players)
            {
                if (p.hp <= 0 || (p.aim < 0 && !p.spraying)) continue;
                var center = Position(p);
                foreach (var option in room.rules.augments)
                {
                    if (option.id != p.augment) continue;
                    float reach = option.reach * scale;
                    if (p.augment == "shaolin" && p.aim >= 0)
                    {
                        GUIUtility.RotateAroundPivot(p.aim, center);
                        float width = option.width * scale;
                        Box(center.x, center.y - width/2, reach, width, new Color(1f,.57f,.22f,crowded ? .10f : .22f));
                        Box(center.x, center.y - 1, reach, 2, Gold);
                        GUI.matrix = groupMatrix;
                    }
                    if (p.augment == "tang" && p.spraying)
                    {
                        var bounds = new Rect(center.x - reach, center.y - reach, reach*2, reach*2);
                        GUI.DrawTexture(bounds, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0,
                            new Color(.47f,1f,.54f,crowded ? .36f : .85f), 2, reach);
                    }
                    break;
                }
            }
            GUI.EndGroup();
            GUI.matrix = matrix;
        }

        static void Disc(Vector2 center, float radius, Color color, float edge = 0)
        {
            var rect = new Rect(center.x - radius, center.y - radius, 2*radius, 2*radius);
            GUI.DrawTexture(rect, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, color, edge, radius);
        }

        void DrawHazards()
        {
            if (state.hazards == null || state.hazards.Length == 0) return;
            float tick = state.tick + Mathf.Clamp((float)(Time.unscaledTimeAsDouble - arrived) * 1000f / room.rules.tickMs, 0, 2);
            var matrix = GUI.matrix;
            foreach (var h in state.hazards)
            {
                var start = new Vector2(h.x, h.y);
                if (h.kind == "rock")
                {
                    GUI.BeginGroup(new Rect(68, 215, 960, 600));
                    float progress = Mathf.InverseLerp(h.start, h.due, tick);
                    Disc(start, h.radius, new Color(1f, .14f, .20f, .22f + progress*.36f));
                    Disc(start, h.radius, new Color(1f, .28f, .34f), 2);
                    if (progress < 1) Disc(start, h.radius*(1-progress), new Color(1f, .69f, .63f), 2);
                    float fall = Mathf.InverseLerp(.66f, 1f, progress);
                    if (fall > 0)
                    {
                        var at = start - Vector2.up * (h.radius*2.5f*(1-fall*fall));
                        Disc(at, h.radius*.62f, new Color(.32f, .28f, .33f));
                        Disc(at, h.radius*.62f, new Color(.89f, .78f, .67f), 2);
                    }
                    GUI.EndGroup();
                    GUI.matrix = matrix;
                    continue;
                }

                Vector2 path = new Vector2(h.endX,h.endY) - start;
                float angle = Mathf.Atan2(path.y,path.x) * Mathf.Rad2Deg;
                float length = path.magnitude;
                // Rotate in arena coordinates before the window's scale and letterboxing.
                var origin = new Vector3(68+h.x, 215+h.y, 0);
                var rotated = matrix * Matrix4x4.TRS(origin, Quaternion.Euler(0,0,angle), Vector3.one);
                GUI.matrix = rotated;
                Box(0, -h.radius, length, h.radius*2, new Color(1f,.81f,.27f,.12f));
                for (float i = 0; i < length; i += 14)
                    Box(i, -1, Mathf.Min(8, length-i), 2, Gold);
                for (int i=0; i<3; i++)
                {
                    float offset = length*(i==0 ? .26f : i==1 ? .74f : 1f);
                    var tip = new Vector3(offset, 0, 0);
                    GUI.matrix = rotated * Matrix4x4.TRS(tip, Quaternion.Euler(0,0,32), Vector3.one);
                    Box(-11, -1, 11, 2, Gold);
                    GUI.matrix = rotated * Matrix4x4.TRS(tip, Quaternion.Euler(0,0,-32), Vector3.one);
                    Box(-11, -1, 11, 2, Gold);
                }
                GUI.matrix = rotated;

                float x = length * Mathf.Clamp01((tick-h.due)/h.travel);
                Box(x-18, -3, 16, 6, new Color(.3f,.16f,.1f));
                Box(x-9, -7, 4, 14, Gold);
                if (h.kind == "club")
                {
                    Box(x-5, -6, 18, 12, new Color(.87f,.58f,.31f));
                    Disc(new Vector2(x+13,0), 6, new Color(.87f,.58f,.31f));
                }
                else
                {
                    Box(x-5, -3, 20, 6, Color.white);
                    Box(x+15, -1, 4, 2, Color.white);
                }
                GUI.matrix = matrix;
            }
        }

        bool CompactLabels()
        {
            if (state.alive > 16) return true;
            if (state.hazards == null || state.hazards.Length == 0) return false;
            foreach (var p in state.players)
            {
                if (p.hp <= 0) continue;
                foreach (var q in state.players)
                    if (q.hp > 0 && p.id < q.id && Mathf.Abs(p.x-q.x)<86 && Mathf.Abs(p.y-q.y)<58)
                        return true;
            }
            return false;
        }

        void DrawBattle()
        {
            string count = $"생존  {state.alive} / {state.count}명";
            string detail = state.bots > 0 ? $"봇 {state.bots}명 포함" : "연결됨";
            Label(875, 63, 520, $"{count}    ·    {detail}", 24, Mint, TextAnchor.MiddleRight);
            Box(44, 150, 1008, 700, Panel);
            Label(67, 162, 440, state.phase == "selection" ? $"문파 선택 · {state.remaining}초 후 전투 시작" : $"진행 {state.tick * room.rules.tickMs / 1000}초", 17, Dim);
            Label(824, 162, 70, "공격", 17, Red);
            Label(900, 162, 70, "수비", 17, Mint);
            Label(976, 162, 70, "회피", 17, Blue);
            Box(68, 215, 960, 600, Panel);
            for (int x = 0; x <= 960; x += 80) Box(68 + x, 215, 1, 600, Grid);
            for (int y = 0; y <= 600; y += 60) Box(68, 215 + y, 960, 1, Grid);

            bool crowded = CompactLabels();
            if (state.alive <= 16 && state.hazards != null)
            {
                foreach (var hazard in state.hazards)
                {
                    if (hazard.due <= state.tick) continue;
                    int n = 0;
                    foreach (var other in state.hazards) if (other.batch == hazard.batch) n++;
                    float seconds = (hazard.due-state.tick)*room.rules.tickMs/1000f;
                    bool rocks = hazard.kind == "rock";
                    string title = rocks ? $"바위 낙하 {n}곳" : $"무기 발사 {n}개";
                    Label(388, 217, 320, $"{title}  ·  {seconds:0.0}초", 16, rocks ? Red : Gold, TextAnchor.MiddleCenter);
                    break;
                }
            }
            DrawAttackAreas(crowded);
            DrawHazards();
            DrawSlashes(crowded ? 30 : 57);
            int augmented = 0;
            foreach (var p in state.players)
            {
                if (p.hp <= 0) continue;
                bool hasAugment = !string.IsNullOrEmpty(p.augment);
                if (hasAugment) augmented++;
                float x = 68 + 960f * p.x / room.rules.width;
                float y = 215 + 600f * p.y / room.rules.height;
                Color color = p.mode == "attack" ? Red : p.mode == "guard" ? Mint : Blue;
                string mode = p.mode == "attack" ? "공격" : p.mode == "guard" ? "수비" : "회피";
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
                var originalColor = GUI.color;
                if (p.mode == "evade") GUI.color = new Color(1f, 1f, 1f, .45f);
                GUI.DrawTextureWithTexCoords(new Rect(x-r, y-r, 2*r, 2*r), sage,
                    new Rect(p.walkFrame / 6f, 0, 1f / 6f, 1));
                GUI.color = originalColor;
                if (p.stunUntil > state.tick)
                {
                    mode = "기절";
                    color = Gold;
                    Disc(new Vector2(x,y), r+3, Gold, 2);
                    Box(x-r, y+r+2, 2*r*(p.stunUntil-state.tick)*room.rules.tickMs/1000f, 3, Gold);
                }
                if (crowded && hasAugment)
                    Box(x+r-4, y-r, 5, 5, p.augment == "hwasan" ? Red : p.augment == "shaolin" ? Gold : Mint);
                Box(x-r-4, y-r-10, 2*r+8, 5, Navy);
                Box(x-r-4, y-r-10, (2*r+8)*p.hp / (float)room.rules.maxHp, 5, color);
                int size = crowded ? 10 : 15;
                float labelY = y-r-21-size/2f-7;
                string tag = "#" + p.id;
                if (!crowded && !string.IsNullOrEmpty(p.nickname)) tag = p.nickname + " " + tag;
                text.fontSize = size;
                float tagWidth = crowded ? 60 : text.CalcSize(new GUIContent(tag)).x + 8;
                float tagX = crowded ? x - 30 : Mathf.Clamp(x - tagWidth / 2, 68, 1028 - tagWidth);
                Label(tagX, labelY, tagWidth, tag, size, Color.white, TextAnchor.MiddleCenter);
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
            Label(520, 162, 240, state.phase == "selection" ? $"문파 확정 {augmented}명" : $"문파 {augmented}명", 17, Gold);
            if (state.phase == "finished") DrawResult();
            DrawInvite();
            Box(1076, 652, 320, 198, Panel);
            Label(1098, 667, 275, "최근 전투", 18, Mint);
            if (state.hits.Length == 0) Label(1098, 714, 275, "최근 타격이 없습니다", 16, Dim);
            for (int i = 0; i < Mathf.Min(3,state.hits.Length); i++)
            {
                var h = state.hits[state.hits.Length-1-i];
                string source = h.kind switch
                {
                    "rock" => "바위", "sword" => "검", "club" => "몽둥이", _ => h.from.ToString()
                };
                int row = 708 + i*37;
                Label(1098, row, 62, $"#{h.id}", 15, Color.white);
                Label(1160, row, 94, $"{source} → {h.to}", 15, Color.white);
                Label(1254, row, 46, $"−{h.damage}", 15, Color.white, TextAnchor.MiddleRight);
                Label(1300, row, 76, $"체력 {h.hp}", 15, Color.white, TextAnchor.MiddleRight);
            }
        }
    }
}
