"""La cláusula de mora de las plantillas de fábrica dice la política de la financiera.

Las financieras llevan copia de los modelos de CrediFlux en `ContractTemplate` (se siembran al
crearlas). Aquí se reemplaza por la versión con `{{mora_clausula}}` únicamente la copia cuyo texto
es idéntico al de fábrica anterior; una copia que la financiera editó no se toca. Los modelos que
ya no coincidan quedan como están (reponerlos: `seed_contract_templates --overwrite`).
"""
from django.db import migrations

# Texto de fábrica anterior (con {{mora_porcentaje}} {{mora_frecuencia}}), tal cual se sembraba.
ANTERIOR = {
    'contrato_prestamo.txt': 'CONTRATO DE PRÉSTAMO PERSONAL CON PAGARÉ\n\nPréstamo número {{loan_number}}\n\nEn {{municipio}}, Provincia de {{provincia}}, {{pais}}, a los {{contract_date}}.\n\nENTRE:\n\nDE UNA PARTE, {{company_name}}, RNC/cédula número {{company_rnc}}, con domicilio en {{company_address}}; quien en lo adelante se denominará LA ACREEDORA.\n\nDE LA OTRA PARTE, {{customer_name}}, mayor de edad, portador(a) de la cédula de identidad y electoral número {{customer_id_number}}, domiciliado(a) y residente en {{customer_address}}; quien en lo adelante se denominará EL DEUDOR.\n\nSE HA CONVENIDO Y PACTADO LO SIGUIENTE:\n\nPRIMERO (Objeto): LA ACREEDORA entrega en calidad de préstamo a EL DEUDOR, quien lo recibe a su entera satisfacción, la suma de {{loan_amount_words}} ({{loan_amount}}), moneda de curso legal.\n\nSEGUNDO (Intereses): El capital prestado devengará intereses a la tasa de {{interest_rate}} mensual, calculados según el método de amortización {{amortization_method}} convenido entre las partes y conforme a la tabla de amortización que se anexa al presente contrato y forma parte integral del mismo.\n\nTERCERO (Forma de pago): EL DEUDOR se obliga a pagar la suma adeudada, que asciende a {{total_con_interes_letras}} ({{total_con_interes}}) entre capital e intereses, mediante {{cantidad_cuotas_letras}} ({{cantidad_cuotas}}) cuotas {{frecuencia_pago_plural}} consecutivas, por los montos y en las fechas que indica la tabla de amortización anexa, siendo la primera cuota de {{monto_cuota_letras}} ({{monto_cuota}}). La primera cuota vence el {{first_payment_date}} y la última el {{final_payment_date}}.\n\nCUARTO (Lugar de pago): Los pagos se realizarán en el domicilio de LA ACREEDORA, {{company_address}}, o por los medios que ésta habilite, y se harán constar mediante recibo.\n\nQUINTO (Mora): La falta de pago de una cuota en la fecha convenida genera, sin necesidad de intimación previa, un recargo por mora equivalente al {{mora_porcentaje}} del valor de la cuota {{mora_frecuencia}}, sin perjuicio de las demás acciones que correspondan a LA ACREEDORA.\n\nSEXTO (Vencimiento anticipado): El incumplimiento en el pago de una cuota hace exigible de pleno derecho el saldo total adeudado, con pérdida del beneficio del término por parte de EL DEUDOR.\n\nSÉPTIMO (Pago anticipado): EL DEUDOR podrá abonar o saldar la deuda antes del plazo pactado, previa solicitud a LA ACREEDORA, quien le informará el saldo a pagar a esa fecha.\n\nOCTAVO (Información crediticia): EL DEUDOR autoriza a LA ACREEDORA a consultar y suministrar su información crediticia a las sociedades de información crediticia autorizadas, conforme a la ley.\n\nNOVENO (Pagaré): EL DEUDOR reconoce adeudar a LA ACREEDORA la suma indicada en el artículo TERCERO y se obliga a pagarla a su orden en las condiciones aquí establecidas. El presente documento sirve de pagaré y de prueba de la obligación contraída.\n\nDÉCIMO (Elección de domicilio y jurisdicción): Para todos los fines y consecuencias de este contrato, las partes eligen domicilio en las direcciones arriba indicadas y se someten a los tribunales competentes de la República Dominicana.\n\nHECHO Y FIRMADO, en dos (2) originales de un mismo tenor y efecto, uno para cada parte, en el lugar y fecha arriba indicados.\n\n\nPOR EL DEUDOR:\n\n\n_________________________________\n{{customer_name}}\nCédula: {{customer_id_number}}\n\n\nPOR LA ACREEDORA:\n\n\n_________________________________\n{{company_name}}\nRNC: {{company_rnc}}\n',
    'pagare_notarial_codeudor.txt': 'PAGARÉ NOTARIAL\n\nACTO NÚMERO ______________ (_____) Y FOLIOS NÚMEROS ______________ (_____). En la Ciudad y Municipio de {{municipio}}, Provincia de {{provincia}}, {{pais}}, a los {{contract_date}}, por ante mí, Licenciado(a) ________________________________, Notario Público de los del Número para el Municipio de {{municipio}}, portador(a) de la cédula de identidad y electoral número ________________, con matrícula del Colegio de Notarios de la República Dominicana número ________, con estudio profesional abierto en ________________________________________________, de esta ciudad; han comparecido: a) De una parte, {{customer_name}}, dominicano(a), mayor de edad, de estado civil ______________, portador(a) de la cédula de identidad y electoral número {{customer_id_number}}, domiciliado(a) y residente en {{customer_address}}; quien en lo adelante, para todos los fines y consecuencias legales del presente acto, se denominará: EL DEUDOR; b) De otra parte, {{guarantor_name}}, dominicano(a), mayor de edad, de estado civil ______________, portador(a) de la cédula de identidad y electoral número {{guarantor_id}}, domiciliado(a) y residente en {{guarantor_address}}, lugar donde hace formal elección de domicilio; quien en lo adelante, para todos los fines y consecuencias legales del presente acto, se denominará: EL CO-DEUDOR; y c) De la otra parte, {{company_name}}, RNC/cédula número {{company_tax_id}}, con domicilio en {{company_address}}; quien en lo adelante, para los fines propios de este acto, se denominará: LA ACREEDORA. Yo, Notario infrascrito, doy fe de conocer a los supraindicados comparecientes y de haberlos identificado, además, por medio de la presentación que me hicieron de sus cédulas de identidad y electoral. Y me han declarado EL DEUDOR y EL CO-DEUDOR:\n\nPRIMERO: Que reconocen ser deudores solidarios de LA ACREEDORA por la suma total de {{total_con_interes_letras}} ({{total_con_interes}}), moneda de curso legal, que comprende el capital recibido a título de préstamo por la suma de {{loan_amount_words}} ({{loan_amount}}) más los intereses y costos del contrato calculados a la tasa de {{interest_rate}} mensual sobre el capital, según el préstamo número {{loan_number}};\n\nSEGUNDO: Que se comprometen y obligan conjunta y solidariamente, por este mismo acto, al pago de la suma adeudada mediante {{cantidad_cuotas_letras}} ({{cantidad_cuotas}}) cuotas {{frecuencia_pago_plural}}, iguales y consecutivas, por un monto de {{monto_cuota_letras}} ({{monto_cuota}}) cada una, contentivas de capital, costos de contrato e intereses, moneda de curso legal, debiendo realizar el primer pago en fecha {{first_payment_date}} y la última cuota en fecha {{final_payment_date}}, hasta el saldo total y satisfactorio de las obligaciones principales y accesorias contraídas;\n\nTERCERO: Los comparecientes declaran y reconocen que se comprometen y obligan conjunta y solidariamente al pago total de la deuda antes indicada frente a LA ACREEDORA, renunciando ambos al beneficio de división y de discusión, así como a cualquier otro beneficio que la ley pudiera otorgarles;\n\nCUARTO: Que en caso de no efectuarse el pago de cualquiera de las cuotas en la fecha convenida, se obligan a pagar una suma adicional equivalente al {{mora_porcentaje}} del valor de dicha cuota {{mora_frecuencia}}, a título de interés indemnizatorio o mora, así como todas las costas y gastos (incluyendo honorarios de abogados) en que pudiera incurrir LA ACREEDORA para su cobro por la vía judicial o por cualquier otra vía, con renuncia expresa del fuero del domicilio y de cualquier otra ley que pudiere favorecerles;\n\nQUINTO: Que la falta de pago de una de las cuotas constituye una violación al compromiso contraído; en consecuencia, reconocen que bajo esa circunstancia pierden ipso facto el beneficio del término, y se hará exigible de pleno derecho el pago total del saldo adeudado a esa fecha, quedando afectados todos sus bienes, muebles e inmuebles, habidos y por haber;\n\nSEXTO: En caso de que EL DEUDOR y EL CO-DEUDOR pretendan saldar dicha deuda antes del plazo establecido en este contrato, se comprometen con LA ACREEDORA a un pago mínimo de seis (6) cuotas a título de indemnización;\n\nSÉPTIMO: EL DEUDOR y EL CO-DEUDOR autorizan expresa y formalmente a LA ACREEDORA a suministrar a los Centros de Información Crediticia la información patrimonial y extrapatrimonial necesaria a los fines de evaluación del crédito por parte de otras instituciones suscriptoras de dichos Centros de Información, reconociendo y garantizando que la revelación de dichas informaciones por parte de LA ACREEDORA, y/o por los Centros de Información Crediticia y/o sus respectivos empleados, funcionarios y accionistas, no conllevará violación de secreto profesional ni generará responsabilidad alguna, al tiempo de renunciar expresa y formalmente al ejercicio de cualesquiera acciones o demandas a los fines de reclamación de daños y perjuicios por dicha causa o motivo, o por el suministro de información inexacta, y prometiendo sumisión de sus representantes, accionistas y demás causahabientes a lo pactado;\n\nOCTAVO: EL DEUDOR y EL CO-DEUDOR reconocen expresamente que deberán realizar los pagos correspondientes al saldo de la deuda en {{company_address}}, lugar donde tiene abiertas sus oficinas LA ACREEDORA.\n\nDe todo lo cual se instrumenta el presente acto, que leído íntegramente a los comparecientes, me declaran encontrarlo conforme por ser la exacta expresión de la verdad, en el día, mes y año preindicados, en mi estudio profesional; y quienes, requeridos a firmar en señal de aprobación, lo hacen junto conmigo y por ante mí, de modo libre y voluntario, Notario Público, que certifico y doy fe.\n\nPOR EL DEUDOR:\n\n\n_________________________________\n{{customer_name}}\n\nPOR EL CO-DEUDOR:\n\n\n_________________________________\n{{guarantor_name}}\n\nPOR LA ACREEDORA:\n\n\n_________________________________\n{{company_name}}\n\n____________________________________________\nLic. ________________________________\nNotario Público\n'}

# Texto de fábrica nuevo (con {{mora_clausula}}).
NUEVO = {'contrato_prestamo.txt': 'CONTRATO DE PRÉSTAMO PERSONAL CON PAGARÉ\n'
                          '\n'
                          'Préstamo número {{loan_number}}\n'
                          '\n'
                          'En {{municipio}}, Provincia de {{provincia}}, {{pais}}, a los '
                          '{{contract_date}}.\n'
                          '\n'
                          'ENTRE:\n'
                          '\n'
                          'DE UNA PARTE, {{company_name}}, RNC/cédula número {{company_rnc}}, con '
                          'domicilio en {{company_address}}; quien en lo adelante se denominará LA '
                          'ACREEDORA.\n'
                          '\n'
                          'DE LA OTRA PARTE, {{customer_name}}, mayor de edad, portador(a) de la '
                          'cédula de identidad y electoral número {{customer_id_number}}, '
                          'domiciliado(a) y residente en {{customer_address}}; quien en lo '
                          'adelante se denominará EL DEUDOR.\n'
                          '\n'
                          'SE HA CONVENIDO Y PACTADO LO SIGUIENTE:\n'
                          '\n'
                          'PRIMERO (Objeto): LA ACREEDORA entrega en calidad de préstamo a EL '
                          'DEUDOR, quien lo recibe a su entera satisfacción, la suma de '
                          '{{loan_amount_words}} ({{loan_amount}}), moneda de curso legal.\n'
                          '\n'
                          'SEGUNDO (Intereses): El capital prestado devengará intereses a la tasa '
                          'de {{interest_rate}} mensual, calculados según el método de '
                          'amortización {{amortization_method}} convenido entre las partes y '
                          'conforme a la tabla de amortización que se anexa al presente contrato y '
                          'forma parte integral del mismo.\n'
                          '\n'
                          'TERCERO (Forma de pago): EL DEUDOR se obliga a pagar la suma adeudada, '
                          'que asciende a {{total_con_interes_letras}} ({{total_con_interes}}) '
                          'entre capital e intereses, mediante {{cantidad_cuotas_letras}} '
                          '({{cantidad_cuotas}}) cuotas {{frecuencia_pago_plural}} consecutivas, '
                          'por los montos y en las fechas que indica la tabla de amortización '
                          'anexa, siendo la primera cuota de {{monto_cuota_letras}} '
                          '({{monto_cuota}}). La primera cuota vence el {{first_payment_date}} y '
                          'la última el {{final_payment_date}}.\n'
                          '\n'
                          'CUARTO (Lugar de pago): Los pagos se realizarán en el domicilio de LA '
                          'ACREEDORA, {{company_address}}, o por los medios que ésta habilite, y '
                          'se harán constar mediante recibo.\n'
                          '\n'
                          'QUINTO (Mora): La falta de pago de una cuota en la fecha convenida '
                          'obliga a EL DEUDOR, sin necesidad de intimación previa, a pagar '
                          '{{mora_clausula}} todas las costas y gastos (incluyendo honorarios de '
                          'abogados) en que incurra LA ACREEDORA para el cobro, sin perjuicio de '
                          'las demás acciones que correspondan a LA ACREEDORA.\n'
                          '\n'
                          'SEXTO (Vencimiento anticipado): El incumplimiento en el pago de una '
                          'cuota hace exigible de pleno derecho el saldo total adeudado, con '
                          'pérdida del beneficio del término por parte de EL DEUDOR.\n'
                          '\n'
                          'SÉPTIMO (Pago anticipado): EL DEUDOR podrá abonar o saldar la deuda '
                          'antes del plazo pactado, previa solicitud a LA ACREEDORA, quien le '
                          'informará el saldo a pagar a esa fecha.\n'
                          '\n'
                          'OCTAVO (Información crediticia): EL DEUDOR autoriza a LA ACREEDORA a '
                          'consultar y suministrar su información crediticia a las sociedades de '
                          'información crediticia autorizadas, conforme a la ley.\n'
                          '\n'
                          'NOVENO (Pagaré): EL DEUDOR reconoce adeudar a LA ACREEDORA la suma '
                          'indicada en el artículo TERCERO y se obliga a pagarla a su orden en las '
                          'condiciones aquí establecidas. El presente documento sirve de pagaré y '
                          'de prueba de la obligación contraída.\n'
                          '\n'
                          'DÉCIMO (Elección de domicilio y jurisdicción): Para todos los fines y '
                          'consecuencias de este contrato, las partes eligen domicilio en las '
                          'direcciones arriba indicadas y se someten a los tribunales competentes '
                          'de la República Dominicana.\n'
                          '\n'
                          'HECHO Y FIRMADO, en dos (2) originales de un mismo tenor y efecto, uno '
                          'para cada parte, en el lugar y fecha arriba indicados.\n'
                          '\n'
                          '\n'
                          'POR EL DEUDOR:\n'
                          '\n'
                          '\n'
                          '_________________________________\n'
                          '{{customer_name}}\n'
                          'Cédula: {{customer_id_number}}\n'
                          '\n'
                          '\n'
                          'POR LA ACREEDORA:\n'
                          '\n'
                          '\n'
                          '_________________________________\n'
                          '{{company_name}}\n'
                          'RNC: {{company_rnc}}\n',
 'pagare_notarial_codeudor.txt': 'PAGARÉ NOTARIAL\n'
                                 '\n'
                                 'ACTO NÚMERO ______________ (_____) Y FOLIOS NÚMEROS '
                                 '______________ (_____). En la Ciudad y Municipio de '
                                 '{{municipio}}, Provincia de {{provincia}}, {{pais}}, a los '
                                 '{{contract_date}}, por ante mí, Licenciado(a) '
                                 '________________________________, Notario Público de los del '
                                 'Número para el Municipio de {{municipio}}, portador(a) de la '
                                 'cédula de identidad y electoral número ________________, con '
                                 'matrícula del Colegio de Notarios de la República Dominicana '
                                 'número ________, con estudio profesional abierto en '
                                 '________________________________________________, de esta '
                                 'ciudad; han comparecido: a) De una parte, {{customer_name}}, '
                                 'dominicano(a), mayor de edad, de estado civil ______________, '
                                 'portador(a) de la cédula de identidad y electoral número '
                                 '{{customer_id_number}}, domiciliado(a) y residente en '
                                 '{{customer_address}}; quien en lo adelante, para todos los fines '
                                 'y consecuencias legales del presente acto, se denominará: EL '
                                 'DEUDOR; b) De otra parte, {{guarantor_name}}, dominicano(a), '
                                 'mayor de edad, de estado civil ______________, portador(a) de la '
                                 'cédula de identidad y electoral número {{guarantor_id}}, '
                                 'domiciliado(a) y residente en {{guarantor_address}}, lugar donde '
                                 'hace formal elección de domicilio; quien en lo adelante, para '
                                 'todos los fines y consecuencias legales del presente acto, se '
                                 'denominará: EL CO-DEUDOR; y c) De la otra parte, '
                                 '{{company_name}}, RNC/cédula número {{company_tax_id}}, con '
                                 'domicilio en {{company_address}}; quien en lo adelante, para los '
                                 'fines propios de este acto, se denominará: LA ACREEDORA. Yo, '
                                 'Notario infrascrito, doy fe de conocer a los supraindicados '
                                 'comparecientes y de haberlos identificado, además, por medio de '
                                 'la presentación que me hicieron de sus cédulas de identidad y '
                                 'electoral. Y me han declarado EL DEUDOR y EL CO-DEUDOR:\n'
                                 '\n'
                                 'PRIMERO: Que reconocen ser deudores solidarios de LA ACREEDORA '
                                 'por la suma total de {{total_con_interes_letras}} '
                                 '({{total_con_interes}}), moneda de curso legal, que comprende el '
                                 'capital recibido a título de préstamo por la suma de '
                                 '{{loan_amount_words}} ({{loan_amount}}) más los intereses y '
                                 'costos del contrato calculados a la tasa de {{interest_rate}} '
                                 'mensual sobre el capital, según el préstamo número '
                                 '{{loan_number}};\n'
                                 '\n'
                                 'SEGUNDO: Que se comprometen y obligan conjunta y solidariamente, '
                                 'por este mismo acto, al pago de la suma adeudada mediante '
                                 '{{cantidad_cuotas_letras}} ({{cantidad_cuotas}}) cuotas '
                                 '{{frecuencia_pago_plural}}, iguales y consecutivas, por un monto '
                                 'de {{monto_cuota_letras}} ({{monto_cuota}}) cada una, '
                                 'contentivas de capital, costos de contrato e intereses, moneda '
                                 'de curso legal, debiendo realizar el primer pago en fecha '
                                 '{{first_payment_date}} y la última cuota en fecha '
                                 '{{final_payment_date}}, hasta el saldo total y satisfactorio de '
                                 'las obligaciones principales y accesorias contraídas;\n'
                                 '\n'
                                 'TERCERO: Los comparecientes declaran y reconocen que se '
                                 'comprometen y obligan conjunta y solidariamente al pago total de '
                                 'la deuda antes indicada frente a LA ACREEDORA, renunciando ambos '
                                 'al beneficio de división y de discusión, así como a cualquier '
                                 'otro beneficio que la ley pudiera otorgarles;\n'
                                 '\n'
                                 'CUARTO: Que en caso de no efectuarse el pago de cualquiera de '
                                 'las cuotas en la fecha convenida, se obligan a pagar '
                                 '{{mora_clausula}} todas las costas y gastos (incluyendo '
                                 'honorarios de abogados) en que pudiera incurrir LA ACREEDORA '
                                 'para su cobro por la vía judicial o por cualquier otra vía, con '
                                 'renuncia expresa del fuero del domicilio y de cualquier otra ley '
                                 'que pudiere favorecerles;\n'
                                 '\n'
                                 'QUINTO: Que la falta de pago de una de las cuotas constituye una '
                                 'violación al compromiso contraído; en consecuencia, reconocen '
                                 'que bajo esa circunstancia pierden ipso facto el beneficio del '
                                 'término, y se hará exigible de pleno derecho el pago total del '
                                 'saldo adeudado a esa fecha, quedando afectados todos sus bienes, '
                                 'muebles e inmuebles, habidos y por haber;\n'
                                 '\n'
                                 'SEXTO: En caso de que EL DEUDOR y EL CO-DEUDOR pretendan saldar '
                                 'dicha deuda antes del plazo establecido en este contrato, se '
                                 'comprometen con LA ACREEDORA a un pago mínimo de seis (6) cuotas '
                                 'a título de indemnización;\n'
                                 '\n'
                                 'SÉPTIMO: EL DEUDOR y EL CO-DEUDOR autorizan expresa y '
                                 'formalmente a LA ACREEDORA a suministrar a los Centros de '
                                 'Información Crediticia la información patrimonial y '
                                 'extrapatrimonial necesaria a los fines de evaluación del crédito '
                                 'por parte de otras instituciones suscriptoras de dichos Centros '
                                 'de Información, reconociendo y garantizando que la revelación de '
                                 'dichas informaciones por parte de LA ACREEDORA, y/o por los '
                                 'Centros de Información Crediticia y/o sus respectivos empleados, '
                                 'funcionarios y accionistas, no conllevará violación de secreto '
                                 'profesional ni generará responsabilidad alguna, al tiempo de '
                                 'renunciar expresa y formalmente al ejercicio de cualesquiera '
                                 'acciones o demandas a los fines de reclamación de daños y '
                                 'perjuicios por dicha causa o motivo, o por el suministro de '
                                 'información inexacta, y prometiendo sumisión de sus '
                                 'representantes, accionistas y demás causahabientes a lo '
                                 'pactado;\n'
                                 '\n'
                                 'OCTAVO: EL DEUDOR y EL CO-DEUDOR reconocen expresamente que '
                                 'deberán realizar los pagos correspondientes al saldo de la deuda '
                                 'en {{company_address}}, lugar donde tiene abiertas sus oficinas '
                                 'LA ACREEDORA.\n'
                                 '\n'
                                 'De todo lo cual se instrumenta el presente acto, que leído '
                                 'íntegramente a los comparecientes, me declaran encontrarlo '
                                 'conforme por ser la exacta expresión de la verdad, en el día, '
                                 'mes y año preindicados, en mi estudio profesional; y quienes, '
                                 'requeridos a firmar en señal de aprobación, lo hacen junto '
                                 'conmigo y por ante mí, de modo libre y voluntario, Notario '
                                 'Público, que certifico y doy fe.\n'
                                 '\n'
                                 'POR EL DEUDOR:\n'
                                 '\n'
                                 '\n'
                                 '_________________________________\n'
                                 '{{customer_name}}\n'
                                 '\n'
                                 'POR EL CO-DEUDOR:\n'
                                 '\n'
                                 '\n'
                                 '_________________________________\n'
                                 '{{guarantor_name}}\n'
                                 '\n'
                                 'POR LA ACREEDORA:\n'
                                 '\n'
                                 '\n'
                                 '_________________________________\n'
                                 '{{company_name}}\n'
                                 '\n'
                                 '____________________________________________\n'
                                 'Lic. ________________________________\n'
                                 'Notario Público\n'}


# Nombres de los modelos de fábrica (para avisar de las copias que la financiera editó).
NOMBRES = {
    'contrato_prestamo.txt': 'Contrato de préstamo (modelo CrediFlux)',
    'pagare_notarial_codeudor.txt': 'Pagaré notarial con co-deudor',
}


def _schema(schema_editor):
    connection = getattr(schema_editor, 'connection', None)
    if connection is None:
        from django.db import connection
    return getattr(connection, 'schema_name', 'public')


def _cambiar(apps, schema_editor, desde, hacia, verbo):
    """Cambia las copias idénticas a `desde[archivo]` por `hacia[archivo]` e informa por schema.

    «Editadas»: copias con el nombre de un modelo de fábrica cuyo texto no es ni el de `desde`
    ni el de `hacia`; no se tocan.
    """
    ContractTemplate = apps.get_model('loans', 'ContractTemplate')
    actualizadas = 0
    editadas = 0
    for archivo, texto in desde.items():
        actualizadas += ContractTemplate.objects.filter(content=texto).update(content=hacia[archivo])
        editadas += (ContractTemplate.objects.filter(name=NOMBRES[archivo])
                     .exclude(content__in=[desde[archivo], hacia[archivo]]).count())
    print(f"  [{_schema(schema_editor)}] cláusula de mora: {actualizadas} copia(s) {verbo}, "
          f"{editadas} editada(s) por la financiera sin tocar")
    return actualizadas, editadas


def poner_clausula_de_mora(apps, schema_editor):
    return _cambiar(apps, schema_editor, ANTERIOR, NUEVO, 'actualizada(s)')


def volver_a_la_anterior(apps, schema_editor):
    return _cambiar(apps, schema_editor, NUEVO, ANTERIOR, 'revertida(s)')


class Migration(migrations.Migration):

    dependencies = [
        ('loans', '0032_condonar_mora'),
    ]

    operations = [
        migrations.RunPython(poner_clausula_de_mora, volver_a_la_anterior),
    ]
