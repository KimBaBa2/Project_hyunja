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
        public int aim = -1;
        public bool spraying;
        public bool online = false;
    }

    [Serializable] internal class Hit
    {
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
    }

    public sealed class ArenaScreen : MonoBehaviour
    {
        static readonly Color Navy = new Color32(11, 21, 39, 255);
        static readonly Color Panel = new Color32(21, 39, 65, 255);
        static readonly Color Mint = new Color32(89, 227, 186, 255);
        static readonly Color Gold = new Color32(255, 211, 128, 255);
        static readonly Color Red = new Color32(255, 151, 118, 255);
        static readonly Color Blue = new Color32(149, 199, 255, 255);
        static readonly Color Dim = new Color32(164, 184, 207, 255);

        ArenaFeed feed;
        Welcome room;
        BattleState state;
        Texture2D qr, sage, attack, dustSheet, background;
        const float DustSeconds = 0.3f;
        readonly List<(Vector2 center, double start)> dust = new();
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
            background = LoadSheet("BG.png");
            background.filterMode = FilterMode.Bilinear;
            sage = LoadSheet("Sage.png");
            attack = LoadSheet("Attack.png");
            dustSheet = LoadSheet("FootDust.png");
            feed = new ArenaFeed(new Uri("ws://127.0.0.1:8788/screen"));
            font = Font.CreateDynamicFontFromOSFont(new[] {"Malgun Gothic", "Apple SD Gothic Neo", "Arial"}, 20);
        }

        void OnDisable()
        {
            feed?.Dispose();
            feed = null;
            if (background) Destroy(background);
            if (sage) Destroy(sage);
            if (attack) Destroy(attack);
            if (dustSheet) Destroy(dustSheet);
            dust.Clear();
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

            for (int i = dust.Count - 1; i >= 0; i--)
                if (now - dust[i].start >= DustSeconds) dust.RemoveAt(i);

            connected = feed.Read(out string greeting, out string frame);
            if (!connected) return;
            if (greeting != null)
            {
                state = null;
                dust.Clear();
                slashes.Clear();
                room = JsonUtility.FromJson<Welcome>(greeting);
                if (qr) Destroy(qr);
                qr = new Texture2D(2, 2, TextureFormat.RGBA32, false) { filterMode = FilterMode.Point };
                ImageConversion.LoadImage(qr, Convert.FromBase64String(room.qr), true);
            }
            if (frame != null)
            {
                var next = JsonUtility.FromJson<BattleState>(frame);
                UpdateDust(next, now);
                UpdateSlashes(next);
                state = next;
            }
        }

        void UpdateDust(BattleState next, double now)
        {
            if (state?.phase != "battle" || next.phase != "battle" || next.tick < state.tick)
            {
                dust.Clear();
                return;
            }
            fighters.Clear();
            foreach (var p in state.players) fighters[p.id] = p;
            foreach (var p in next.players)
            {
                // Frames 1 and 4 touch the ground. Frame 0 also represents idle.
                if (p.hp <= 0 || (p.walkFrame != 1 && p.walkFrame != 4)) continue;
                if (fighters.TryGetValue(p.id, out var previous) && previous.walkFrame != p.walkFrame)
                    dust.Add((Position(p), now));
            }
        }

        void DrawDust(float radius)
        {
            int frames = dustSheet.width / dustSheet.height;
            double now = Time.unscaledTimeAsDouble;
            foreach (var puff in dust)
            {
                int index = (int)((now - puff.start) * frames / DustSeconds);
                var rect = new Rect(68 + puff.center.x - radius / 2, 215 + puff.center.y + radius * .4f, radius, radius);
                GUI.DrawTextureWithTexCoords(rect, dustSheet, new Rect(index / (float)frames, 0, 1f / frames, 1));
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
                        Box(center.x, center.y - width/2, reach, width, new Color(.85f,.32f,.05f,crowded ? .20f : .36f));
                        Box(center.x, center.y - 1, reach, 2, new Color32(164, 62, 14, 255));
                        GUI.matrix = groupMatrix;
                    }
                    if (p.augment == "tang" && p.spraying)
                    {
                        var bounds = new Rect(center.x - reach, center.y - reach, reach*2, reach*2);
                        GUI.DrawTexture(bounds, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0,
                            new Color(.02f,.46f,.28f,crowded ? .55f : .95f), 2, reach);
                    }
                    break;
                }
            }
            GUI.EndGroup();
            GUI.matrix = matrix;
        }

        void FighterLabel(float x, float y, float width, string value, int size, Color color)
        {
            text.fontSize = size;
            float w = Mathf.Min(width, text.CalcSize(new GUIContent(value)).x + 6);
            Box(x + (width - w)/2, y + 5, w, size + 4, new Color32(8, 19, 36, 220));
            Label(x, y, width, value, size, color, TextAnchor.MiddleCenter);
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
            Box(68, 215, 960, 600, Navy);
            GUI.color = new Color(1f, 1f, 1f, .8f);
            GUI.DrawTexture(new Rect(68, 215, 960, 600), background, ScaleMode.ScaleToFit);
            GUI.color = Color.white;

            bool crowded = state.alive > 16;
            DrawAttackAreas(crowded);
            DrawDust(crowded ? 10 : 19);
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
                if (crowded && hasAugment)
                    Box(x+r-4, y-r, 5, 5, p.augment == "hwasan" ? Red : p.augment == "shaolin" ? Gold : Mint);
                Box(x-r-5, y-r-11, 2*r+10, 7, Navy);
                Box(x-r-4, y-r-10, (2*r+8)*p.hp / (float)room.rules.maxHp, 5, color);
                int size = crowded ? 10 : 15;
                float labelY = y-r-21-size/2f-7;
                string tag = "#" + p.id;
                if (!crowded && !string.IsNullOrEmpty(p.nickname)) tag = p.nickname + " " + tag;
                text.fontSize = size;
                float tagWidth = crowded ? 60 : text.CalcSize(new GUIContent(tag)).x + 8;
                float tagX = crowded ? x - 30 : Mathf.Clamp(x - tagWidth / 2, 68, 1028 - tagWidth);
                FighterLabel(tagX, labelY, tagWidth, tag, size, Color.white);
                if (!crowded)
                {
                    FighterLabel(x-40, y-71, 80, p.hp.ToString(), 14, color);
                    FighterLabel(x-50, y+19, 100, p.online ? mode : mode + "·자동", 15, color);
                    if (hasAugment)
                    {
                        foreach (var option in room.rules.augments)
                        {
                            if (option.id != p.augment) continue;
                            FighterLabel(x-38, y+41, 76, option.name, 15, Gold);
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
                string source = h.from.ToString();
                int row = 708 + i*37;
                Label(1098, row, 62, $"#{h.id}", 15, Color.white);
                Label(1160, row, 94, $"{source} → {h.to}", 15, Color.white);
                Label(1254, row, 46, $"−{h.damage}", 15, Color.white, TextAnchor.MiddleRight);
                Label(1300, row, 76, $"체력 {h.hp}", 15, Color.white, TextAnchor.MiddleRight);
            }
        }
    }
}
