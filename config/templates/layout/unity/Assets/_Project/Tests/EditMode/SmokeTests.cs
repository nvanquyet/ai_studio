using System.Linq;
using NUnit.Framework;
using UnityEditor;

namespace {{NAMESPACE}}.Tests
{
    /// <summary>Kept green from day one: proves the project compiles and the studio setup is in place.</summary>
    public class SmokeTests
    {
        [Test]
        public void MainSceneIsInBuildSettings()
        {
            Assert.That(EditorBuildSettings.scenes.Any(s => s.enabled && s.path == "Assets/_Project/Scenes/Main.unity"),
                "Assets/_Project/Scenes/Main.unity must be an enabled scene in Build Settings");
        }

        [Test]
        public void GameHasAName()
        {
            Assert.That(GameInfo.Name, Is.Not.Empty);
        }
    }
}
