using System.Collections;
using NUnit.Framework;
using Studio;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.TestTools;

namespace {{NAMESPACE}}.Tests
{
    /// <summary>
    /// The scripted playthrough: the milestone gate runs these (node tools/studio-unity.mjs playthrough).
    /// QA extends it: drive the game through each GDD acceptance criterion and capture one screenshot per step.
    /// </summary>
    public class PlaythroughTests
    {
        [UnityTest]
        public IEnumerator MainSceneLoadsAndRenders()
        {
            SceneManager.LoadScene(0);
            yield return null;
            yield return null;
            Assert.That(Camera.main, Is.Not.Null, "The first Build Settings scene needs a camera tagged MainCamera");
            StudioShots.Capture("01-main-scene");
        }
    }
}
