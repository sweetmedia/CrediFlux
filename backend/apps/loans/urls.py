"""
URLs for loans app
"""
from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    CustomerViewSet, CustomerDocumentViewSet, LoanViewSet, LoanPaymentViewSet,
    LoanScheduleViewSet, CollateralViewSet, CollectionReminderViewSet, CollectionContactViewSet,
    ContractTemplateViewSet, ContractViewSet,
    public_contract_view, public_contract_sign,
    LoanCalculatorView, LoanCalculatorPdfView, GuarantorViewSet,
)

app_name = 'loans'

router = DefaultRouter()
router.register(r'customers', CustomerViewSet, basename='customer')
router.register(r'customer-documents', CustomerDocumentViewSet, basename='customer-document')
router.register(r'payments', LoanPaymentViewSet, basename='payment')
router.register(r'schedules', LoanScheduleViewSet, basename='schedule')
router.register(r'collaterals', CollateralViewSet, basename='collateral')
router.register(r'collection-reminders', CollectionReminderViewSet, basename='collection-reminder')
router.register(r'collection-contacts', CollectionContactViewSet, basename='collection-contact')
router.register(r'contract-templates', ContractTemplateViewSet, basename='contract-template')
router.register(r'contracts', ContractViewSet, basename='contract')
router.register(r'guarantors', GuarantorViewSet, basename='guarantor')

# Multi-contact
from .views import CustomerPhoneViewSet, CustomerEmailViewSet, CustomerReferenceViewSet
router.register(r'customer-phones', CustomerPhoneViewSet, basename='customer-phone')
router.register(r'customer-emails', CustomerEmailViewSet, basename='customer-email')
router.register(r'customer-references', CustomerReferenceViewSet, basename='customer-reference')

# Geolocation
from .views_geolocation import CollectorVisitViewSet, CollectorLocationViewSet
from .views_dashboard import CollectionsDashboardView, ManagerDashboardView
from .views_collectors import AssignCollectorView, CollectorsView
from .views_overdue import OverdueBoardView
from .views_policy import PolicyImpactView
router.register(r'collector-visits', CollectorVisitViewSet, basename='collector-visit')
router.register(r'collector-locations', CollectorLocationViewSet, basename='collector-location')

router.register(r'', LoanViewSet, basename='loan')  # Root viewset must be last

urlpatterns = [
    # Loan calculator (no loan record created)
    path('calculate/', LoanCalculatorView.as_view(), name='loan-calculate'),
    path('calculate/pdf/', LoanCalculatorPdfView.as_view(), name='loan-calculate-pdf'),

    # Dashboards de Gerencia y Cobranza (antes del router: `<pk>/` del LoanViewSet no los tapa)
    path('dashboard/manager/', ManagerDashboardView.as_view(), name='dashboard-manager'),
    path('dashboard/collections/', CollectionsDashboardView.as_view(), name='dashboard-collections'),

    # Cobrador asignado (antes del router por la misma razón)
    path('collectors/', CollectorsView.as_view(), name='collectors'),
    path('assign-collector/', AssignCollectorView.as_view(), name='assign-collector'),
    path('overdue-board/', OverdueBoardView.as_view(), name='overdue-board'),
    path('policy-impact/', PolicyImpactView.as_view(), name='policy-impact'),

    # Public contract signature endpoints (no auth required)
    path('public/contracts/<str:token>/', public_contract_view, name='public-contract-view'),
    path('public/contracts/<str:token>/sign/', public_contract_sign, name='public-contract-sign'),

    # Standard authenticated endpoints
    path('', include(router.urls)),
]
