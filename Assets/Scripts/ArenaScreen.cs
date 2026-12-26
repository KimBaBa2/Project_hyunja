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
        public int travel, fade;
    }

    [Serializable] internal class ArenaRules
    {
        public int width = 0, height = 0, maxHp = 0, tickMs = 0, reach = 0, halfArc = 0;
        public AugmentOption[] augments = Array.Empty<AugmentOption>();
    }

    [Serializable] internal class Welcome
    {
        public string qr = "", url = "";
        public ArenaRules rules = null;
    }

    [Serializable] internal class Fighter
    {
        public int id = 0, x = 0, y = 0, hp = 0, walkFrame = 0, hair = 0;
        public string mode = "", augment = "", nickname = "";
        public int aim = -1, stunUntil = 0;
        public float reach = 0, width = 0;
        public bool hidden = false;
        public bool spraying;
        public bool online = false;
    }

    [Serializable] internal class Swing
    {
        public int from = 0, tick = 0, x = 0, y = 0;
        public float angle = 0;
        public bool thrust;
        public float reach, width;
    }

    [Serializable] internal class Hazard
    {
        public int id, batch, start, due;
        public float x, y, radius, endX, endY, travel, angle;
        public int owner, target, until;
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
        public int round = 0, picked = 0, remaining = 0, entering = 0, spectators = 0;
        public LobbyMember[] roster = Array.Empty<LobbyMember>();
        public string notice = "";
        public bool canJoin = false;
        public string phase = "";
        public int[] density = Array.Empty<int>();
        public RoundResult result = null;
        public Fighter[] players = Array.Empty<Fighter>();
        public Hit[] hits = Array.Empty<Hit>();
        public Swing[] swings = Array.Empty<Swing>();
        public Hazard[] cues = Array.Empty<Hazard>(), walls = Array.Empty<Hazard>(), images = Array.Empty<Hazard>();
        public Hazard[] hazards = Array.Empty<Hazard>();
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
        Texture2D qr, sage, sorim, hair2, attack, dustSheet, thrust, background;
        const float DustSeconds = 0.3f;
        readonly List<(Vector2 center, double start)> dust = new();
        AugmentOption fist;
        double arrived;
        const float SlashSeconds = 0.3f;
        readonly List<(Vector2 center, float angle, double start, float reach)> slashes = new();
        const double HitStopSeconds = 0.05;
        readonly Dictionary<int, Fighter> fighters = new();
        readonly Dictionary<int, (Fighter pose, double until)> impacts = new();
        readonly List<Rect> occupied = new();
        double receivedAt;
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
            sorim = LoadSheet("Abata_run_sorim_1.png");
            hair2 = LoadSheet("Hair_run_sorim_2_2.png");
            attack = LoadSheet("Attack.png");
            dustSheet = LoadSheet("FootDust.png");
            thrust = LoadSheet("Thrust.png");
            feed = new ArenaFeed(new Uri("ws://127.0.0.1:8788/screen"));
            font = Font.CreateDynamicFontFromOSFont(new[] {"Malgun Gothic", "Apple SD Gothic Neo", "Arial"}, 20);
        }

        void OnDisable()
        {
            feed?.Dispose();
            feed = null;
            if (background) Destroy(background);
            if (sage) Destroy(sage);
            if (sorim) Destroy(sorim);
            if (hair2) Destroy(hair2);
            if (attack) Destroy(attack);
            if (dustSheet) Destroy(dustSheet);
            dust.Clear();
            if (thrust) Destroy(thrust);
            slashes.Clear();
            impacts.Clear();
            fighters.Clear();
            if (qr) Destroy(qr);
            if (font) Destroy(font);
            text = null;
            numberStyle = null;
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
                impacts.Clear();
                fighters.Clear();
                room = JsonUtility.FromJson<Welcome>(greeting);
                fist = Array.Find(room.rules.augments, option => option.id == "shaolin");
                if (qr) Destroy(qr);
                qr = new Texture2D(2, 2, TextureFormat.RGBA32, false) { filterMode = FilterMode.Point };
                ImageConversion.LoadImage(qr, Convert.FromBase64String(room.qr), true);
            }
            if (frame != null)
            {
                var next = JsonUtility.FromJson<BattleState>(frame);
                UpdateDust(next, now);
                UpdateEffects(next, now);
                state = next;
                if (state.phase == "battle" && state.alive > 16) LayoutCrowd();
                arrived = now;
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

        void UpdateEffects(BattleState next, double now)
        {
            if (state == null || next.tick < state.tick ||
                (next.phase != "battle" && next.phase != "finished"))
            {
                slashes.Clear();
                impacts.Clear();
            }
            else if (next.tick == state.tick) return;
            else if (state.phase == "battle")
            {
                // A swing can hit any number of players, including zero.
                foreach (var swing in next.swings)
                {
                    if (swing.thrust || swing.tick <= state.tick || swing.tick > next.tick) continue;
                    float age = (next.tick - swing.tick) * room.rules.tickMs / 1000f;
                    if (age < SlashSeconds)
                        slashes.Add((Origin(swing), swing.angle, now - age, swing.reach));
                }

                // Compare HP rather than iterating the bounded recent-hit log.
                foreach (var p in next.players)
                {
                    if (fighters.TryGetValue(p.id, out var previous) && previous.hp > p.hp)
                        impacts[p.id] = (previous, now + HitStopSeconds);
                }
            }

            receivedAt = now;
            fighters.Clear();
            foreach (var p in next.players) fighters[p.id] = p;
        }

        Vector2 Origin(Swing s) =>
            new Vector2(960f * s.x / room.rules.width, 600f * s.y / room.rules.height);

        // The supplied graph faces left. Cell coordinates are measured from its right edge.
        void DrawThrust(Swing swing, float age, bool crowded)
        {
            if (fist == null || age <= 0 || age >= fist.travel + fist.fade) return;
            float progress = Mathf.Min(1f, age / fist.travel);
            int index = Mathf.Max(0, (int)((age - fist.travel) * 16 / fist.fade));
            var origin = Origin(swing);
            float length = (swing.reach > 0 ? swing.reach : fist.reach) * progress * 960f / room.rules.width;
            float height = (swing.width > 0 ? swing.width : fist.width) * 128f / 90f * 600f / room.rules.height;
            GUIUtility.RotateAroundPivot(swing.angle + 180f, origin);
            GUI.color = new Color(1f, 1f, 1f, crowded ? .75f : 1f);
            var uv = new Rect((index % 4 + 3f / 224f) / 4f, (3 - index / 4) / 4f, 219f / 896f, .25f);
            GUI.DrawTextureWithTexCoords(new Rect(origin.x - length, origin.y - height / 2, length, height), thrust, uv);
            GUI.color = Color.white;
        }

        void DrawSwings(bool crowded)
        {
            double now = Time.unscaledTimeAsDouble;
            float radius = room.rules.reach * 960f / room.rules.width;
            // Align the visible blade in the existing 128px sprite with the reach.
            float size = radius * 128f / 53f;
            int frames = attack.width / attack.height;
            Rect Blade(Vector2 center) => new Rect(center.x - size / 2, center.y - size / 2, size, size);
            GUI.BeginGroup(new Rect(68, 215, 960, 600));
            var matrix = GUI.matrix;
            foreach (var swing in state.swings)
            {
                if (swing.thrust)
                {
                    float age = state.tick - swing.tick + (float)((now - receivedAt) * 1000 / room.rules.tickMs);
                    DrawThrust(swing, age, crowded);
                    GUI.matrix = matrix;
                    continue;
                }
                double remaining = (swing.tick - state.tick) * room.rules.tickMs / 1000.0;
                if (now - receivedAt >= remaining) continue;
                var origin = Origin(swing);
                var warning = new Color(1f, 0.73f, 0.35f, crowded ? 0.38f : 0.85f);
                // The two edges and the outer arc use the same bounds as the server.
                for (int side = -1; side <= 1; side += 2)
                {
                    float edge = swing.angle + side * room.rules.halfArc;
                    GUIUtility.RotateAroundPivot(edge, origin);
                    Box(origin.x, origin.y - 0.75f, radius, 1.5f, warning);
                    GUI.matrix = matrix;
                }
                GUIUtility.RotateAroundPivot(swing.angle, origin);
                GUI.color = warning;
                GUI.DrawTextureWithTexCoords(Blade(origin), attack, new Rect(3f / frames, 0, 1f / frames, 1));
                GUI.matrix = matrix;
                GUI.color = Color.white;
            }
            GUI.color = new Color(1f, 1f, 1f, crowded ? 0.58f : 1f);
            foreach (var slash in slashes)
            {
                int index = (int)((now - slash.start) * frames / SlashSeconds);
                if (index >= frames) continue;
                size = (slash.reach > 0 ? slash.reach : room.rules.reach) * 960f / room.rules.width * 128f / 53f;
                GUIUtility.RotateAroundPivot(slash.angle, slash.center);
                GUI.DrawTextureWithTexCoords(Blade(slash.center), attack, new Rect(index / (float)frames, 0, 1f / frames, 1));
                GUI.matrix = matrix;
            }
            GUI.color = Color.white;
            GUI.EndGroup();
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
            else if (state.phase == "zone") DrawZones();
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

        // During a close fight, keep nameplates off the fighters and their impact flashes.
        bool LabelFits(Rect box)
        {
            if (box.xMin < 68 || box.xMax > 1028 || box.yMin < 215 || box.yMax > 815) return false;
            foreach (var other in occupied)
                if (box.Overlaps(other)) return false;
            return true;
        }

        Rect LabelSlot(float x, float y, float width, float height)
        {
            Rect At(float cx, float cy) => new Rect(Mathf.Clamp(cx-width/2, 68, 1028-width),
                Mathf.Clamp(cy-height/2, 215, 815-height), width, height);
            for (int ring = 0; ring < 4; ring++)
            {
                float dx = 26 + width/2 + ring * width;
                float dy = 33 + height/2 + ring * height;
                if (LabelFits(At(x,y-dy))) return At(x,y-dy);
                if (LabelFits(At(x-dx,y))) return At(x-dx,y);
                if (LabelFits(At(x+dx,y))) return At(x+dx,y);
                if (LabelFits(At(x,y+dy))) return At(x,y+dy);
                if (LabelFits(At(x-dx,y+dy))) return At(x-dx,y+dy);
                if (LabelFits(At(x+dx,y+dy))) return At(x+dx,y+dy);
            }
            return At(x,y-33-height/2);
        }

        void FighterLabel(Fighter p, float x, float y, string mode, Color color)
        {
            string tag = string.IsNullOrEmpty(p.nickname) ? $"#{p.id}" : $"{p.nickname} #{p.id}";
            if (!p.online) mode += "·자동";
            string augment = "";
            foreach (var option in room.rules.augments)
                if (option.id == p.augment) augment = option.name;
            text.fontSize = 15;
            float width = text.CalcSize(new GUIContent(tag)).x + 8;
            var top = new Rect(Mathf.Clamp(x-width/2, 68, 1028-width), y-67, width, 36);
            var bottom = new Rect(x-36, y+24, 72, augment.Length == 0 ? 19 : 40);
            if (LabelFits(top) && LabelFits(bottom))
            {
                occupied.Add(top);
                occupied.Add(bottom);
                BattleText(top.x, y-54, width, tag, 15, Color.white);
                BattleText(x-40, y-71, 80, p.hp.ToString(), 14, color);
                BattleText(x-50, y+19, 100, mode, 15, color);
                if (augment.Length > 0) BattleText(x-38, y+41, 76, augment, 15, Gold);
                return;
            }

            // Keep the name and health together when the usual two rows would hide a neighbour.
            string detail = $"{mode} · {p.hp}";
            width = Mathf.Max(width, text.CalcSize(new GUIContent(detail)).x + 8);
            float height = augment.Length == 0 ? 38 : 56;
            var slot = LabelSlot(x, y, width, height);
            var edge = new Vector2(Mathf.Clamp(x, slot.xMin, slot.xMax), Mathf.Clamp(y, slot.yMin, slot.yMax));
            var delta = new Vector2(x, y) - edge;
            if (delta.magnitude > 35)
            {
                var matrix = GUI.matrix;
                GUIUtility.RotateAroundPivot(Mathf.Atan2(delta.y, delta.x) * Mathf.Rad2Deg, edge);
                Box(edge.x, edge.y, delta.magnitude - 17, 1, color);
                GUI.matrix = matrix;
            }
            occupied.Add(slot);
            Box(slot.x, slot.y, width, height, Navy);
            Label(slot.x, slot.y-5, width, tag, 14, Color.white, TextAnchor.MiddleCenter);
            Label(slot.x, slot.y+13, width, detail, 13, color, TextAnchor.MiddleCenter);
            if (augment.Length > 0) Label(slot.x, slot.y+31, width, augment, 13, Gold, TextAnchor.MiddleCenter);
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
                    float reach = (p.reach > 0 ? p.reach : option.reach) * scale;
                    if (p.augment == "shaolin" && p.aim >= 0)
                    {
                        GUIUtility.RotateAroundPivot(p.aim, center);
                        float width = (p.width > 0 ? p.width : option.width) * scale;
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

        void BattleText(float x, float y, float width, string value, int size, Color color)
        {
            text.fontSize = size;
            float w = Mathf.Min(width, text.CalcSize(new GUIContent(value)).x + 6);
            Box(x + (width - w)/2, y + 5, w, size + 4, new Color32(8, 19, 36, 220));
            Label(x, y, width, value, size, color, TextAnchor.MiddleCenter);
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

        static readonly string[] ZoneLevels = { "비어 있음", "여유", "보통", "혼잡" };
        static readonly Color[] ZoneColors = { Blue, Mint, Gold, Red };
        static readonly Vector2[] ZoneLabels = {
            new Vector2(480,180), new Vector2(680,241), new Vector2(680,375),
            new Vector2(480,436), new Vector2(280,375), new Vector2(280,241)
        };

        void DrawZones()
        {
            Label(875, 63, 520, $"구역 선택  ·  {state.remaining}초", 29, Gold, TextAnchor.MiddleRight);
            Box(44, 150, 1008, 700, Panel);
            Label(68, 162, 960, "휴대폰에서 시작 구역을 선택하세요", 22, Mint);
            GUI.color = new Color(.65f, .65f, .65f);
            GUI.DrawTexture(new Rect(68, 215, 960, 600), background, ScaleMode.ScaleToFit);
            GUI.color = Color.white;
            var center = new Vector2(68 + 480, 215 + 308);
            var matrix = GUI.matrix;
            Box(center.x - 386, center.y - 1, 769, 2, Gold);
            float angle = Mathf.Atan(1.1f) * Mathf.Rad2Deg;
            GUIUtility.RotateAroundPivot(angle, center);
            Box(center.x - 183, center.y - 1, 366, 2, Gold);
            GUI.matrix = matrix;
            GUIUtility.RotateAroundPivot(-angle, center);
            Box(center.x - 183, center.y - 1, 366, 2, Gold);
            GUI.matrix = matrix;
            for (int i = 0; i < ZoneLabels.Length && i < state.density.Length; i++)
            {
                var p = ZoneLabels[i] + new Vector2(68, 215);
                int level = Mathf.Clamp(state.density[i], 0, 3);
                Box(p.x-66, p.y-36, 132, 72, Navy);
                Box(p.x-66, p.y-36, 132, 3, ZoneColors[level]);
                Label(p.x-66, p.y-34, 132, ((char)('A'+i)).ToString(), 23, Color.white, TextAnchor.MiddleCenter);
                Label(p.x-66, p.y-2, 132, ZoneLevels[level], 19, ZoneColors[level], TextAnchor.MiddleCenter);
            }
            DrawInvite();
            Label(1076, 670, 320, "먼저 고르면 외곽부터 배치됩니다", 17, Mint, TextAnchor.MiddleCenter);
            Label(1076, 716, 320, "미선택 시 가장 한산한 구역에 배정", 16, Dim, TextAnchor.MiddleCenter);
        }

        // Use the same 960x600 projection for the floor, combat effects and
        // fighter anchors. Number plates keep their screen size while zooming.
        const int CrowdColumns = 34, CrowdRows = 18;
        readonly bool[] reserved = new bool[CrowdColumns * CrowdRows];
        readonly Dictionary<int, Vector2> markers = new();
        float crowdZoom;
        Vector2 crowdOffset;

        static Vector2 Cell(int index) => new Vector2(
            18 + index % CrowdColumns * 28, 34 + index / CrowdColumns * 32);

        void LayoutCrowd()
        {
            var min = new Vector2(960,600);
            var max = Vector2.zero;
            foreach (var p in state.players)
            {
                if (p.hp <= 0) continue;
                var point = Position(p);
                min = Vector2.Min(min, point);
                max = Vector2.Max(max, point);
            }
            crowdZoom = Mathf.Min(3.3f, Mathf.Min(912 / Mathf.Max(1,max.x-min.x),
                                                   546 / Mathf.Max(1,max.y-min.y)));
            crowdOffset = new Vector2(480,307) - (min+max) * (crowdZoom/2);
            markers.Clear();
            occupied.Clear();
            Array.Clear(reserved, 0, reserved.Length);
            foreach (var p in state.players)
            {
                if (p.hp <= 0) continue;
                var point = Position(p)*crowdZoom + crowdOffset;
                var rect = new Rect(point.x-14,point.y-22,28,32);
                foreach (var previous in occupied)
                {
                    if (!previous.Overlaps(rect)) continue;
                    // Keep an occupied marker at the real anchor and move only the newcomer.
                    float closest = float.PositiveInfinity;
                    int slot = -1;
                    for (int i = 0; i < reserved.Length; i++)
                    {
                        if (reserved[i]) continue;
                        float d = (Cell(i)-point).sqrMagnitude;
                        if (d >= closest) continue;
                        closest = d;
                        slot = i;
                    }
                    point = Cell(slot);
                    rect.position = point - new Vector2(14,22);
                    break;
                }
                // Each box blocks at most four cells. 612 cells cover 150 fighters.
                for (int i = 0; i < reserved.Length; i++)
                {
                    var delta = Cell(i)-point;
                    if (Mathf.Abs(delta.x)<28 && Mathf.Abs(delta.y)<32) reserved[i] = true;
                }
                occupied.Add(rect);
                markers[p.id] = point + new Vector2(68,215);
            }
        }

        void DrawCrowdLinks()
        {
            var matrix = GUI.matrix;
            foreach (var p in state.players)
            {
                if (!markers.TryGetValue(p.id, out var point)) continue;
                var anchor = Position(p)*crowdZoom + crowdOffset + new Vector2(68,215);
                var delta = point-anchor;
                if (delta.sqrMagnitude <= 64) continue;
                GUIUtility.RotateAroundPivot(Mathf.Atan2(delta.y,delta.x)*Mathf.Rad2Deg, anchor);
                Box(anchor.x,anchor.y,delta.magnitude,1,Dim);
                GUI.matrix = matrix;
                Disc(anchor,2,Navy);
            }
        }

        GUIStyle numberStyle;
        void DrawCrowdTag(Fighter p, float x, float y, Color color)
        {
            if (!string.IsNullOrEmpty(p.augment))
                Box(x+8,y-6,4,4,p.augment == "hwasan" ? Red : p.augment == "shaolin" ? Gold : Mint);
            Box(x-11,y+7,22,4,Navy);
            Box(x-10,y+8,20f*p.hp/room.rules.maxHp,2,color);
            Box(x-13,y-21,26,12,Navy);
            numberStyle ??= new GUIStyle(text) { alignment = TextAnchor.MiddleCenter,
                padding = new RectOffset(), clipping = TextClipping.Clip };
            numberStyle.normal.textColor = Color.white;
            numberStyle.fontSize = p.id < 1000 ? 10 : p.id < 10000 ? 8 : 7;
            GUI.Label(new Rect(x-13,y-22,26,14), $"#{p.id}", numberStyle);
        }

        void DrawBattle()
        {
            string count = $"생존  {state.alive} / {state.count}명";
            string detail = state.bots > 0 ? $"봇 {state.bots}명 포함" : "연결됨";
            Label(875, 63, 520, $"{count}    ·    {detail}", 24, Mint, TextAnchor.MiddleRight);
            Box(44, 150, 1008, 700, Panel);
            Label(67, 162, 440, state.phase == "custom" ? $"외형 변경 · {state.remaining}초" : state.phase == "selection" ? (state.round == 0 ? "문파 선택" : $"카드 선택 {state.round}/6") + $" · {state.remaining}초" : $"진행 {state.tick * room.rules.tickMs / 1000}초", 17, Dim);
            Label(824, 162, 70, "공격", 17, Red);
            Label(900, 162, 70, "수비", 17, Mint);
            Label(976, 162, 70, "회피", 17, Blue);
            Box(68, 215, 960, 600, Navy);
            bool dense = state.phase == "battle" && state.alive > 16;
            var boardMatrix = GUI.matrix;
            if (dense)
            {
                var origin = new Vector2(68,215);
                var translation = origin*(1-crowdZoom) + crowdOffset;
                GUI.matrix = boardMatrix * Matrix4x4.TRS(translation, Quaternion.identity,
                    new Vector3(crowdZoom,crowdZoom,1));
                var clip = origin - crowdOffset/crowdZoom;
                GUI.BeginGroup(new Rect(clip.x,clip.y,960/crowdZoom,600/crowdZoom));
                // Restore the existing board coordinates for every effect inside this clip.
                GUI.BeginGroup(new Rect(-clip.x,-clip.y,1440,900));
            }
            GUI.color = new Color(1f, 1f, 1f, .8f);
            GUI.DrawTexture(new Rect(68, 215, 960, 600), background, ScaleMode.ScaleToFit);
            GUI.color = Color.white;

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
            if (state.cues != null) foreach (var cue in state.cues)
            {
                var center = new Vector2(68+cue.x,215+cue.y);
                var saved = GUI.matrix;
                if (cue.kind == "HU1")
                {
                    GUIUtility.RotateAroundPivot(cue.angle, center);
                    Box(center.x, center.y-21.6f, 162, 43.2f, new Color(1,.7f,.2f,.4f));
                }
                else if (cue.kind == "HU2")
                {
                    if (fighters.TryGetValue(cue.target, out var target))
                    {
                        center = new Vector2(68+target.x,215+target.y);
                        float elapsed = state.tick-cue.start+(float)(Time.unscaledTimeAsDouble-receivedAt)*1000/room.rules.tickMs;
                        GUIUtility.RotateAroundPivot(Mathf.Floor(elapsed)*137.5f,center);
                        Box(center.x-24, center.y-1,48,2,Gold);
                    }
                }
                else if (cue.kind != "SU3")
                {
                    if (fighters.TryGetValue(cue.owner, out var caster))
                        center = new Vector2(68+caster.x,215+caster.y);
                    float radius = cue.kind == "TU2" ? 172.8f : cue.kind == "TU1" || cue.kind == "TU3" ? 144 : cue.kind == "HU3" ? 108 : 22;
                    Disc(center,radius,Gold,2);
                }
                GUI.matrix = saved;
            }
            if (state.walls != null) foreach (var w in state.walls)
                Disc(new Vector2(68+w.x,215+w.y),72,Gold,3);
            if (state.images != null) foreach (var w in state.images)
                Disc(new Vector2(68+w.x,215+w.y),12,Red,3);
            DrawAttackAreas(crowded);
            DrawHazards();
            DrawDust(crowded ? 10 : 19);
            DrawSwings(crowded);
            if (dense)
            {
                GUI.EndGroup();
                GUI.EndGroup();
                GUI.matrix = boardMatrix;
                DrawCrowdLinks();
            }
            occupied.Clear();
            if (!crowded)
            {
                foreach (var fighter in state.players)
                    if (fighter.hp > 0)
                        occupied.Add(new Rect(68+fighter.x-24, 215+fighter.y-31, 48, 55));
            }
            int augmented = 0;
            foreach (var p in state.players)
            {
                bool struck = impacts.TryGetValue(p.id, out var impact) &&
                    Time.unscaledTimeAsDouble < impact.until;
                if (p.hp <= 0 && (dense || !struck)) continue;
                var pose = struck ? impact.pose : p;
                bool hasAugment = !string.IsNullOrEmpty(p.augment);
                if (hasAugment && p.hp > 0) augmented++;
                float x = 68 + 960f * pose.x / room.rules.width;
                float y = 215 + 600f * pose.y / room.rules.height;
                Color color = p.mode == "attack" ? Red : p.mode == "guard" ? Mint : Blue;
                string mode = p.mode == "attack" ? "공격" : p.mode == "guard" ? "수비" : "회피";
                if (dense)
                {
                    var mark = markers[p.id];
                    x = mark.x;
                    y = mark.y;
                }
                int r = dense ? 7 : crowded ? 10 : 19;
                if (struck)
                {
                    GUI.DrawTexture(new Rect(x-r-3, y-r-3, 2*r+6, 2*r+6), Texture2D.whiteTexture,
                        ScaleMode.StretchToFill, true, 0, Color.white, 2, 4);
                    GUI.color = new Color(2.8f, 2.5f, 2.2f, 1f);
                }
                if (!struck && p.hidden) GUI.color = new Color(1f, 1f, 1f, .45f);
                var bounds = new Rect(x-r, y-r, 2*r, 2*r);
                var uv = new Rect(pose.walkFrame / 6f, 0, 1f / 6f, 1);
                bool isSorim = p.augment == "shaolin";
                GUI.DrawTextureWithTexCoords(bounds, isSorim ? sorim : sage, uv);
                if (isSorim && p.hair == 2) GUI.DrawTextureWithTexCoords(bounds, hair2, uv);
                GUI.color = Color.white;
                if (p.hp <= 0) continue;
                if (p.stunUntil > state.tick)
                {
                    mode = "기절";
                    color = Gold;
                    Disc(new Vector2(x,y), r+3, Gold, 2);
                    Box(x-r, y+r+2, 2*r*(p.stunUntil-state.tick)*room.rules.tickMs/1000f, 3, Gold);
                }
                if (dense)
                {
                    DrawCrowdTag(p,x,y,color);
                    continue;
                }
                if (crowded && hasAugment)
                    Box(x+r-4, y-r, 5, 5, p.augment == "hwasan" ? Red : p.augment == "shaolin" ? Gold : Mint);
                Box(x-r-5, y-r-11, 2*r+10, 7, Navy);
                Box(x-r-4, y-r-10, (2*r+8)*p.hp / (float)room.rules.maxHp, 5, color);
                if (crowded)
                    BattleText(x-30, y-r-33, 60, $"#{p.id}", 10, Color.white);
                else
                    FighterLabel(p, x, y, mode, color);
            }
            Label(520, 162, 240, state.phase == "selection" ? $"선택 확정 {state.picked}명" : $"문파 {augmented}명", 17, Gold);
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
