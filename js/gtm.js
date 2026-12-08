(function (window, document, scriptTag, layerName, containerId) {
    window[layerName] = window[layerName] || [];
    window[layerName].push({
        "gtm.start": new Date().getTime(),
        event: "gtm.js"
    });

    const firstScript = document.getElementsByTagName(scriptTag)[0];
    const gtmScript = document.createElement(scriptTag);
    const layerQuery = layerName !== "dataLayer"
        ? `&l=${layerName}`
        : "";
    gtmScript.async = true;
    gtmScript.src =
        `https://www.googletagmanager.com/gtm.js?id=${containerId}${layerQuery}`;
    firstScript.parentNode.insertBefore(gtmScript, firstScript);
})(window, document, "script", "dataLayer", "GTM-MD7WG4DV");
