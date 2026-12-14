"""Referencias del cliente (personales, laborales, comerciales)."""
from django.db import models
from phonenumber_field.modelfields import PhoneNumberField
from apps.core.models import UUIDModel, TimeStampedModel


class CustomerReference(UUIDModel, TimeStampedModel):
    RELATIONSHIP_CHOICES = [
        ('familiar', 'Familiar'),
        ('personal', 'Personal'),
        ('laboral', 'Laboral'),
        ('comercial', 'Comercial'),
    ]

    customer = models.ForeignKey(
        'loans.Customer',
        on_delete=models.CASCADE,
        related_name='references',
    )
    full_name = models.CharField('nombre completo', max_length=150)
    phone = PhoneNumberField('teléfono', region='DO')
    relationship = models.CharField('relación', max_length=20, choices=RELATIONSHIP_CHOICES)
    notes = models.CharField('notas', max_length=200, blank=True)

    class Meta:
        db_table = 'customer_references'
        ordering = ['created_at']

    def __str__(self):
        return f'{self.full_name} ({self.get_relationship_display()})'
