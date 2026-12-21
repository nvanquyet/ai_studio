// AI Studio: screenshots for the playthrough gate and task evidence. Do not edit; the studio replaces this file.
using System;
using System.IO;
using UnityEngine;

namespace Studio
{
    /// <summary>
    /// Renders a camera into a PNG. Works in batch mode with graphics (the studio runs PlayMode tests without -nographics).
    /// Files go to the STUDIO_SHOTS folder the studio sets (ROOT/Screenshots/playthrough), else a temp folder.
    /// </summary>
    public static class StudioShots
    {
        public static string Folder
        {
            get
            {
                var env = Environment.GetEnvironmentVariable("STUDIO_SHOTS");
                return string.IsNullOrEmpty(env) ? Path.Combine(Application.temporaryCachePath, "studio-shots") : env;
            }
        }

        /// <summary>Capture the main camera (or the given one) as Folder/name.png. Returns the file path.</summary>
        public static string Capture(string name, Camera cam = null, int width = 1280, int height = 720)
        {
            cam = cam != null ? cam : Camera.main;
            if (cam == null) cam = UnityEngine.Object.FindFirstObjectByType<Camera>();
            if (cam == null) throw new InvalidOperationException("No camera to capture: add a camera tagged MainCamera.");
            var safe = string.Join("_", name.Split(Path.GetInvalidFileNameChars()));
            return Render(cam, Path.Combine(Folder, safe + ".png"), width, height);
        }

        public static string Render(Camera cam, string file, int width, int height)
        {
            var rt = new RenderTexture(width, height, 24);
            var previousTarget = cam.targetTexture;
            var previousActive = RenderTexture.active;
            var tex = new Texture2D(width, height, TextureFormat.RGB24, false);
            try
            {
                cam.targetTexture = rt;
                cam.Render();
                RenderTexture.active = rt;
                tex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
                tex.Apply();
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                File.WriteAllBytes(file, tex.EncodeToPNG());
                Debug.Log("[studio] screenshot " + file);
                return file;
            }
            finally
            {
                cam.targetTexture = previousTarget;
                RenderTexture.active = previousActive;
                UnityEngine.Object.DestroyImmediate(tex);
                rt.Release();
                UnityEngine.Object.DestroyImmediate(rt);
            }
        }
    }
}
