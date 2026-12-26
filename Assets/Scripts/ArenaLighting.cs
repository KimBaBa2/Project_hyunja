using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering.Universal;
using Object = UnityEngine.Object;

namespace Hyunja
{
    // The server and the 960 x 600 board use top-left coordinates. Only the
    // character camera flips Y. Other IMGUI elements keep their original space.
    internal sealed class ArenaLighting : IDisposable
    {
        const int Layer = 30;
        const float KeyShade = .32f, Reflection = .42f, CastLength = .12f, ShadowOpacity = .36f;
        static readonly Vector2 Key = new Vector2(-.65f, .76f).normalized;
        static readonly Color Fire = new Color32(255, 135, 61, 255);
        static readonly Color Gold = new Color32(255, 207, 88, 255);
        static readonly Color Mint = new Color32(95, 229, 187, 255);

        readonly GameObject root;
        readonly Camera camera, main;
        readonly bool restoreLayer;
        readonly RenderTexture board, shadow;
        RenderTexture straight;
        readonly Sprite[] sage, sorim, hwasan;
        // Shared normal, shield and damage materials for each hair layer.
        readonly Material[] materials = new Material[5 * 3];
        float arenaScale;
        Vector2 arenaOffset;
        readonly List<SpriteRenderer> bodies = new();
        readonly List<(Rect bounds, bool hidden)> feet = new();
        readonly List<Light2D> lights = new();
        readonly Dictionary<int,int> sprays = new();
        readonly List<(Hazard cue, Vector2 at)> endings = new();
        int bodyCount, lightCount;
        bool translucent;

        static RenderTexture Target(string name, int width, int height, int depth = 0)
        {
            var rt = new RenderTexture(width, height, depth, RenderTextureFormat.ARGB32) {
                name = name, filterMode = depth > 0 ? FilterMode.Point : FilterMode.Bilinear,
                wrapMode = TextureWrapMode.Clamp
            };
            rt.Create();
            return rt;
        }

        static Sprite[] Frames(Texture2D sheet)
        {
            var result = new Sprite[6];
            for (int i = 0; i < result.Length; i++)
                result[i] = Sprite.Create(sheet, new Rect(i * 32, 0, 32, 32), Vector2.one * .5f,
                    1, 0, SpriteMeshType.FullRect);
            return result;
        }

        GameObject Child(string name)
        {
            var obj = new GameObject(name) { layer = Layer };
            obj.transform.SetParent(root.transform, false);
            return obj;
        }

        public ArenaLighting(Transform owner, Texture2D original, Texture2D monk, Texture2D monkHair,
            Texture2D swordsman, Texture2D hair1, Texture2D hair2, Texture2D hair3)
        {
            root = new GameObject("Arena lighting");
            root.transform.SetParent(owner, false);
            sage = Frames(original);
            sorim = Frames(monk);
            hwasan = Frames(swordsman);
            var layers = new Texture2D[] { null, monkHair, hair1, hair2, hair3 };
            var shader = Resources.Load<Shader>("ArenaSage");
            for (int i = 0; i < materials.Length; i++)
            {
                var m = materials[i] = new Material(shader);
                int layer = i / 3;
                m.SetTexture("_Hair", layers[layer]);
                m.SetFloat("_HairOrder", layer == 0 ? 0 : layer == 2 || layer == 4 ? -1 : 1);
                m.SetFloat("_Flash", i % 3);
                m.SetVector("_Sun", new Vector4(Key.x, Key.y, KeyShade, 0));
                m.SetFloat("_Bounce", Reflection);
            }

            shadow = Target("Foot shadow", 96, 32);
            materials[0].SetVector("_Cast", new Vector4(-Key.x * CastLength * 1.5f, -.025f, ShadowOpacity, 0));
            var saved = RenderTexture.active;
            Graphics.Blit(Texture2D.whiteTexture, shadow, materials[0], 2);
            RenderTexture.active = saved;

            board = Target("Lit fighters", 960, 600, 24);
            main = Camera.main;
            restoreLayer = main && (main.cullingMask & (1 << Layer)) != 0;
            if (main) main.cullingMask &= ~(1 << Layer);
            camera = Child("Fighter camera").AddComponent<Camera>();
            camera.enabled = false;
            // URP culls lights by layer too. SampleScene's Global Light 2D is on Default.
            camera.cullingMask = (1 << Layer) | 1;
            camera.orthographic = true;
            camera.orthographicSize = 300;
            camera.transform.position = new Vector3(480, -300, -10);
            camera.nearClipPlane = .1f;
            camera.farClipPlane = 20;
            camera.allowHDR = false;
            camera.allowMSAA = false;
            camera.clearFlags = CameraClearFlags.SolidColor;
            camera.backgroundColor = Color.clear;
            camera.targetTexture = board;
            camera.depth = -10;
            camera.GetUniversalAdditionalCameraData().renderPostProcessing = false;
        }

        public void Dispose()
        {
            root.SetActive(false);
            if (main && restoreLayer) main.cullingMask |= 1 << Layer;
            camera.targetTexture = null;
            Object.Destroy(root);
            foreach (var m in materials) Object.Destroy(m);
            foreach (var s in sage) Object.Destroy(s);
            foreach (var s in sorim) Object.Destroy(s);
            foreach (var s in hwasan) Object.Destroy(s);
            Object.Destroy(shadow);
            Object.Destroy(board);
            if (straight) Object.Destroy(straight);
        }

        public void Reset()
        {
            sprays.Clear();
            endings.Clear();
            camera.enabled = false;
            bodyCount = lightCount = 0;
            HideUnused();
        }

        // HU1 and TU3 resolve as their warning disappears. Keep the warning's
        // last position for three ticks, never track a caster who just hid.
        public void Snapshot(BattleState previous, BattleState next, Dictionary<int,Fighter> last)
        {
            if (next.phase != "battle" || previous?.phase != "battle" || previous.tick > next.tick)
                Reset();
            else
            {
                for (int i = endings.Count - 1; i >= 0; i--)
                    if (next.tick >= endings[i].cue.until + 3) endings.RemoveAt(i);
                foreach (var c in previous.cues)
                {
                    if ((c.kind != "HU1" && c.kind != "TU3") || previous.tick >= c.until ||
                        next.tick < c.until || next.tick >= c.until + 3) continue;
                    var at = c.kind == "TU3" && last.TryGetValue(c.owner, out var p)
                        ? new Vector2(p.x,p.y) : new Vector2(c.x,c.y);
                    endings.Add((c, at));
                }
            }
            foreach (var p in next.players)
            {
                if (p.spraying && p.hp > 0) sprays.TryAdd(p.id, next.tick);
                else sprays.Remove(p.id);
            }
        }

        public void Begin(bool updateBodies, float scale, Vector2 offset)
        {
            arenaScale = scale;
            arenaOffset = offset;
            camera.enabled = true;
            lightCount = 0;
            if (!updateBodies) return;
            bodyCount = 0;
            translucent = false;
        }

        public void Body(Fighter p, Fighter pose, Vector2 center, int radius, int flash, Vector2 scale)
        {
            if (bodyCount == bodies.Count)
            {
                var sr = Child("Sage").AddComponent<SpriteRenderer>();
                sr.sortingOrder = bodyCount;
                bodies.Add(sr);
                feet.Add(default);
            }
            var body = bodies[bodyCount++];
            bool monk = p.augment == "shaolin";
            bool swordsman = p.augment == "hwasan";
            bool hidden = flash == 0 && p.hidden;
            translucent |= hidden;
            feet[bodyCount - 1] = (new Rect(68 + center.x + radius/16f - 1.25f*radius,
                215 + center.y + (.875f-.48f)*radius, 2.5f*radius, .96f*radius), hidden);
            var frame = (monk ? sorim : swordsman ? hwasan : sage)[pose.walkFrame];
            int layer = monk && p.hair == 2 ? 1 :
                swordsman && p.hair >= 1 && p.hair <= 3 ? p.hair + 1 : 0;
            var mat = materials[3 * layer + flash];
            // Pin the feet at the shadow's centre while the torso springs upward.
            body.transform.position = new Vector3(center.x, -center.y + .875f * radius * (scale.y - 1), 0);
            body.transform.localScale = new Vector3(scale.x, scale.y, 1) * (radius / 16f);
            if (body.sprite != frame) body.sprite = frame;
            if (body.sharedMaterial != mat) body.sharedMaterial = mat;
            body.color = new Color(1,1,1,hidden ? .45f : 1);
            body.enabled = true;
        }

        public void HideUnused()
        {
            for (int i = bodyCount; i < bodies.Count && bodies[i].enabled; i++) bodies[i].enabled = false;
            for (int i = lightCount; i < lights.Count && lights[i].enabled; i++) lights[i].enabled = false;
        }

        public void DrawShadows()
        {
            var prior = GUI.color;
            bool hidden = false;
            for (int i = 0; i < bodyCount; i++)
            {
                var foot = feet[i];
                if (hidden != foot.hidden)
                {
                    hidden = foot.hidden;
                    GUI.color = hidden ? new Color(1,1,1,.45f) : prior;
                }
                GUI.DrawTexture(foot.bounds, shadow);
            }
            GUI.color = prior;
        }

        public void DrawBodies()
        {
            RenderTexture display = board;
            if (translucent)
            {
                if (!straight)
                {
                    straight = Target("Straight alpha fighters", board.width, board.height);
                    straight.filterMode = FilterMode.Point;
                }
                var prior = RenderTexture.active;
                Graphics.Blit(board, straight, materials[0], 1);
                RenderTexture.active = prior;
                display = straight;
            }
            GUI.DrawTexture(new Rect(68,215,960,600), display);
        }

        void Glow(Color tint, Vector2 center, float radius, float strength)
        {
            if (strength <= .05f || radius <= 0) return;
            if (lights.Count == lightCount)
            {
                var l = Child("Reflected light").AddComponent<Light2D>();
                l.lightType = Light2D.LightType.Point;
                l.blendStyleIndex = 1; // Additive in Renderer2D.asset
                l.shadowsEnabled = false;
                l.pointLightInnerRadius = 0;
                l.falloffIntensity = .55f;
                lights.Add(l);
            }
            var lamp = lights[lightCount++];
            lamp.enabled = true;
            // All attack geometry stays in world units until it reaches the 960 x 600 camera.
            lamp.transform.position = new Vector3(center.x * arenaScale + arenaOffset.x, -center.y * arenaScale - arenaOffset.y, 0);
            lamp.pointLightOuterRadius = radius * arenaScale;
            lamp.color = tint;
            lamp.intensity = strength * Reflection;
        }

        static Vector2 Direction(float radians) => new Vector2(Mathf.Cos(radians), Mathf.Sin(radians));

        public void Blade(Vector2 origin, float degrees, float reach, float progress)
        {
            float angle = degrees * Mathf.Deg2Rad + .93f - Mathf.Min(1,progress*4) * 1.42f;
            Glow(Fire, origin + Direction(angle) * (.68f * reach), 1.07f * reach,
                .9f * Mathf.Min(1,(1-progress)*1.6f));
        }

        public void Combat(BattleState state, Dictionary<int,Fighter> players, AugmentOption fist, float tick)
        {
            foreach (var p in state.players)
                if (p.hp > 0 && p.spraying && sprays.TryGetValue(p.id, out int start))
                    Glow(Mint, new Vector2(p.x,p.y), p.reach > 0 ? p.reach : 86.4f, .83f * (1 - (tick-start)/4));

            foreach (var s in state.swings)
            {
                float age = tick - s.tick;
                if (!s.thrust || fist == null || age <= 0 || age >= fist.travel + fist.fade) continue;
                float distance = (s.reach > 0 ? s.reach : fist.reach) * Mathf.Min(1, age / fist.travel);
                float radius = (s.width > 0 ? s.width : fist.width) / 2 + 22;
                int count = Mathf.Max(1,Mathf.CeilToInt(distance / radius));
                var step = Direction(s.angle * Mathf.Deg2Rad) * (distance/count);
                for (int i = 1; i <= count; i++)
                    Glow(Gold, new Vector2(s.x,s.y) + step*i, radius,
                        .86f * Mathf.Min(1, (fist.travel + fist.fade - age) / fist.fade));
            }
            foreach (var c in state.cues)
            {
                var pos = c.kind != "HU1" && players.TryGetValue(c.owner, out var p)
                    ? new Vector2(p.x,p.y) : new Vector2(c.x,c.y);
                Ultimate(c, pos, tick, players);
            }
            foreach (var end in endings) Ultimate(end.cue, end.at, tick, players);
            // SU3 can end early when its owner dies. Use the actual wall, not the cast position.
            foreach (var w in state.walls)
                for (int i = 0; i < 8; i++)
                    Glow(Gold, new Vector2(w.x,w.y) + Direction(i * Mathf.PI / 4)*72,
                        50, .74f * Mathf.Min(1,(w.until-tick)/3));
        }

        void Ultimate(Hazard c, Vector2 at, float tick, Dictionary<int,Fighter> players)
        {
            if (tick < c.start || c.until <= c.start) return;
            float t = (tick - c.start) / (c.until - c.start);
            float remaining = c.until - tick;
            if (c.kind == "HU1" || c.kind == "TU3")
            {
                float power = remaining > 0 ? .12f + .25f*t : 1 + remaining/3;
                if (c.kind == "TU3") Glow(Mint, at, 144, power);
                else
                {
                    var step = Direction(c.angle * Mathf.Deg2Rad) * (54 * Mathf.Min(1,t));
                    for (int i = 0; i < 4; i++) Glow(Fire, at + i*step, 52, power);
                }
                return;
            }
            if (remaining <= 0) return;
            float glow = (.44f + .56f*Mathf.Pow(1-t,6)) * Mathf.Min(1,remaining/3);
            switch (c.kind)
            {
                case "HU2":
                    if (players.TryGetValue(c.target, out var q))
                        Glow(Fire, new Vector2(q.x,q.y) + Direction(t * 6 * Mathf.PI)*18, 61, .92f);
                    break;
                case "HU3": Glow(Fire, at, 108, .96f*(1-t*t)); break;
                case "SU1": Glow(Gold, at, 48, glow); break;
                case "SU2": Glow(Gold, at, 44, glow*(.86f+.14f*Mathf.Cos(t*6*Mathf.PI))); break;
                case "TU1": Glow(Mint, at, 144-90*t, .85f*(1-t*t*t*t)); break;
                case "TU2": Glow(Mint, at, 172.8f, glow*.86f); break;
            }
        }
    }
}
