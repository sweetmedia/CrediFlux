from django.apps import AppConfig


class ConstructoraConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.constructora'
    verbose_name = 'Constructora'

    def ready(self):
        from corsheaders.signals import check_request_enabled

        from .public import cors_allows_public_api

        # CORS de la API pública: sólo los orígenes que cada tenant configuró.
        check_request_enabled.connect(cors_allows_public_api, dispatch_uid='constructora_public_api_cors')
