window.onload = function () {
    window.ui = SwaggerUIBundle({
        url: document.documentElement.dataset.spec,
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        plugins: [SwaggerUIBundle.plugins.DownloadUrl],
        layout: 'StandaloneLayout',
        validatorUrl: null, // Never send the specification to a third party.
    });
};
