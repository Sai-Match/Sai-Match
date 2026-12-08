window.gtag = window.gtag || function () {
    window.dataLayer.push(arguments);
};

document.querySelectorAll("a[data-analytics-event]").forEach((link) => {
    link.addEventListener("click", (event) => {
        if (
            event.button !== 0
            || event.metaKey
            || event.ctrlKey
            || event.shiftKey
            || event.altKey
            || (link.target && link.target !== "_self")
        ) {
            return;
        }

        event.preventDefault();
        let navigated = false;
        let navigationTimeout;
        const navigate = () => {
            if (!navigated) {
                navigated = true;
                window.clearTimeout(navigationTimeout);
                window.location.assign(link.href);
            }
        };

        navigationTimeout = window.setTimeout(navigate, 2000);
        window.gtag("event", link.dataset.analyticsEvent, {
            send_to: "G-SF1R9LH0NR",
            event_callback: navigate,
            event_timeout: 2000
        });
    });
});
