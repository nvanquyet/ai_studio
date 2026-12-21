// AI Studio: batch tools for setup, the playthrough gate and screenshots. Do not edit; the studio replaces this file.
// Called by tools/studio-unity.mjs with -batchmode -executeMethod Studio.Editor.StudioBatch.<Method>.
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Studio.Editor
{
    public static class StudioBatch
    {
        const string MainScene = "Assets/_Project/Scenes/Main.unity";
        static readonly string[] Folders =
        {
            "Assets/_Project/Scenes", "Assets/_Project/Prefabs", "Assets/_Project/Data", "Assets/_Project/Scripts/Editor",
            "Assets/_Project/Art/Models", "Assets/_Project/Art/Animations", "Assets/_Project/Art/Textures",
            "Assets/_Project/Art/Materials", "Assets/_Project/Art/UI",
        };
        static AddAndRemoveRequest request;

        static string Arg(string name)
        {
            var a = Environment.GetCommandLineArgs();
            var i = Array.IndexOf(a, name);
            return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
        }

        /// <summary>Folders, the Main scene in Build Settings, then the packages listed in -studioPackages "a;b".</summary>
        public static void Setup()
        {
            try
            {
                foreach (var f in Folders) Directory.CreateDirectory(f);
                AssetDatabase.Refresh();
                EnsureMainScene();
                var packages = (Arg("-studioPackages") ?? "").Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(p => p.Trim()).Where(p => p.Length > 0).ToArray();
                if (packages.Length == 0) { Debug.Log("[studio] setup done, no packages to add"); EditorApplication.Exit(0); return; }
                Debug.Log("[studio] adding packages: " + string.Join(", ", packages));
                request = Client.AddAndRemove(packages, null);
                EditorApplication.update += WaitForPackages;
            }
            catch (Exception e) { Debug.LogError("[studio] setup failed: " + e); EditorApplication.Exit(1); }
        }

        static void WaitForPackages()
        {
            if (request == null || !request.IsCompleted) return;
            EditorApplication.update -= WaitForPackages;
            if (request.Status == StatusCode.Success)
            {
                Debug.Log("[studio] packages: " + string.Join(", ", request.Result.Select(p => p.packageId)));
                EditorApplication.Exit(0);
            }
            else
            {
                Debug.LogError("[studio] package install failed: " + (request.Error != null ? request.Error.message : "unknown error"));
                EditorApplication.Exit(1);
            }
        }

        static void EnsureMainScene()
        {
            if (!File.Exists(MainScene))
            {
                var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
                EditorSceneManager.SaveScene(scene, MainScene);
                Debug.Log("[studio] created " + MainScene);
            }
            if (!EditorBuildSettings.scenes.Any(s => s.path == MainScene))
            {
                EditorBuildSettings.scenes = EditorBuildSettings.scenes.Append(new EditorBuildSettingsScene(MainScene, true)).ToArray();
                Debug.Log("[studio] added to Build Settings: " + MainScene);
            }
            AssetDatabase.SaveAssets();
        }

        /// <summary>One screenshot per enabled Build Settings scene into -studioShots.</summary>
        public static void SceneShots()
        {
            var code = 0;
            try
            {
                var dir = Arg("-studioShots") ?? StudioShots.Folder;
                var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
                if (scenes.Length == 0) throw new InvalidOperationException("No enabled scene in Build Settings.");
                for (var i = 0; i < scenes.Length; i++)
                {
                    EditorSceneManager.OpenScene(scenes[i], OpenSceneMode.Single);
                    var cam = Camera.main != null ? Camera.main : UnityEngine.Object.FindFirstObjectByType<Camera>();
                    if (cam == null) throw new InvalidOperationException("Scene " + scenes[i] + " has no camera.");
                    StudioShots.Render(cam, Path.Combine(dir, string.Format("scene-{0:00}-{1}.png", i + 1, Path.GetFileNameWithoutExtension(scenes[i]))), 1280, 720);
                }
                Debug.Log("[studio] scene shots PASS: " + scenes.Length);
            }
            catch (Exception e) { Debug.LogError("[studio] scene shots FAIL: " + e); code = 1; }
            EditorApplication.Exit(code);
        }

        /// <summary>One screenshot of -studioScene into -studioOut.</summary>
        public static void Shot()
        {
            var code = 0;
            try
            {
                var scene = Arg("-studioScene"); var file = Arg("-studioOut");
                if (string.IsNullOrEmpty(scene) || string.IsNullOrEmpty(file)) throw new ArgumentException("-studioScene and -studioOut are required");
                EditorSceneManager.OpenScene(scene, OpenSceneMode.Single);
                var cam = Camera.main != null ? Camera.main : UnityEngine.Object.FindFirstObjectByType<Camera>();
                if (cam == null) throw new InvalidOperationException("Scene has no camera.");
                StudioShots.Render(cam, file, 1280, 720);
            }
            catch (Exception e) { Debug.LogError("[studio] shot FAIL: " + e); code = 1; }
            EditorApplication.Exit(code);
        }
    }
}
