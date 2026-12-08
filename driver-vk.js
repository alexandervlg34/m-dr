(function () {
    "use strict";

    const bridge = window.vkBridge;
    const params = new URLSearchParams(window.location.search);
    const platform = params.get("vk_platform") || "";
    const appId = params.get("vk_app_id");
    const userId = params.get("vk_user_id");
    const isVk = Boolean(bridge && appId && (bridge.isEmbedded() || bridge.isWebView()));
    const cloudKey = "driver_save";
    const cacheKey = isVk && userId ? `driver.save.${appId}.${userId}` : "driver.save";
    const legacyKeys = ["money", "isSoundEnabled", "noAds", "hasPlayed", "skills"];
    const interstitial = { ad_format: "interstitial" };
    const listeners = new Set();

    let hostHidden = false;
    let cloudLoaded = false;
    let cloudWriting = false;
    let pending = null;

    function send(method, data, timeout = 5000) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeout);
            Promise.resolve().then(() => bridge.send(method, data)).then(
                (result) => {
                    clearTimeout(timer);
                    resolve(result);
                },
                (error) => {
                    clearTimeout(timer);
                    reject(error);
                }
            );
        });
    }

    function notifyVisibility() {
        listeners.forEach((listener) => listener(hostHidden || document.hidden));
    }

    document.addEventListener("visibilitychange", notifyVisibility);
    if (isVk) {
        bridge.subscribe(({ detail }) => {
            if (detail?.type === "VKWebAppViewHide" || detail?.type === "VKWebAppViewRestore") {
                hostHidden = detail.type === "VKWebAppViewHide";
                notifyVisibility();
            }
        });
    }

    const ready = isVk
        ? send("VKWebAppInit").then(({ result }) => result === true).catch((error) => {
            console.warn("VK Bridge initialization failed", error);
            return false;
        })
        : Promise.resolve(false);

    function readCache() {
        try {
            return JSON.parse(localStorage.getItem(cacheKey)) || {};
        } catch {
            return {};
        }
    }

    function writeCache(json, dirty) {
        try {
            localStorage.setItem(cacheKey, JSON.stringify({ json, dirty }));
        } catch (error) {
            console.warn("Could not save Driver progress locally", error);
        }
    }

    function readLegacy(values) {
        if (!legacyKeys.some((key) => values[key]))
            return null;

        const asBool = (value) => String(value).toLowerCase() === "true";
        return JSON.stringify({
            money: Number.parseInt(values.money, 10) || 0,
            isSoundEnabled: !values.isSoundEnabled || asBool(values.isSoundEnabled),
            noAds: asBool(values.noAds),
            hasPlayed: asBool(values.hasPlayed),
            skills: values.skills || ""
        });
    }

    async function load() {
        const cache = readCache();
        if (!await ready)
            return cache.json || null;

        try {
            const response = await send("VKWebAppStorageGet", { keys: [cloudKey, ...legacyKeys] });
            const values = Object.fromEntries(response.keys.map(({ key, value }) => [key, value]));
            cloudLoaded = true;
            if (cache.dirty && cache.json) {
                save(cache.json);
                return cache.json;
            }

            const json = values[cloudKey] || readLegacy(values) || cache.json || null;
            if (json) writeCache(json, false);
            return json;
        } catch (error) {
            console.warn("Could not read Driver progress from VK", error);
            return cache.json || null;
        }
    }

    async function syncCloud() {
        cloudWriting = true;
        try {
            while (pending !== null) {
                const json = pending;
                const response = await send("VKWebAppStorageSet", { key: cloudKey, value: json });
                if (response.result !== true)
                    throw new Error("VK did not save Driver progress");

                if (pending === json) {
                    pending = null;
                    writeCache(json, false);
                }
            }
        } catch (error) {
            console.warn("Could not sync Driver progress to VK", error);
        } finally {
            cloudWriting = false;
        }
    }

    function save(json) {
        writeCache(json, cloudLoaded || readCache().dirty === true);
        if (cloudLoaded) {
            pending = json;
            if (!cloudWriting) void syncCloud();
        }
    }

    window.driverVk = {
        language: params.get("vk_language") || navigator.language || "en",
        isMobile: platform ? platform.startsWith("mobile_") :
            /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
            (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1),
        subscribeVisibility(listener) {
            listeners.add(listener);
            listener(hostHidden || document.hidden);
        },
        load,
        save,
        async showBanner() {
            if (!await ready) return false;
            const banner = await send("VKWebAppShowBannerAd", {
                banner_location: "bottom",
                layout_type: "resize",
                height_type: "compact",
                orientation: "horizontal",
                can_close: true
            });
            if (banner.result !== true || banner.layout_type !== "overlay")
                return banner.result === true;
            await send("VKWebAppHideBannerAd");
            return false;
        },
        async checkInterstitial() {
            if (!await ready) return false;
            return (await send("VKWebAppCheckNativeAds", interstitial)).result === true;
        },
        async showInterstitial() {
            if (!await ready) return false;
            return (await send("VKWebAppShowNativeAds", interstitial, 120000)).result === true;
        }
    };
})();
