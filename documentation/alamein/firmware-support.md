# P06 · اختبار الفيرموير على الحاسوب وعلى اللوحة

**القرار** نختار الفيرموير ونوع التشغيل واللوحة كلًا على حدة. يحتفظ Blaze بالفيزياء والتصادمات والتوقيت وإنتاج الحساسات. يُضاف لكل بروتوكول محوّل صغير يتعامل مع رسائل الفيرموير ووحداته. يظل منطق التحكم داخل الفيرموير، ويُسجّل اسم الجزء المسؤول عن المزج في كل تجربة.

[الخطة ومعايير القبول](Blaze_Alamein_Final_Plan.md#p06) · [تشغيل عينة C وESP32](../../scripts/alamein/firmware/README.md) · [اختبار الحساسات](sensors.md) · [تشغيل الجسور الحالية](../guide/linux-autopilot.md)

```mermaid
flowchart TD
    A["حركة المركبة في Blaze"] --> B["قياسات P05 بتوقيتها"]
    B --> C["محوّل البروتوكول"]
    C --> D{"مكان تشغيل الفيرموير"}
    D --> E["SITL على الحاسوب"]
    D --> F["HITL على لوحة معزولة"]
    E --> G{"نوع الخرج"}
    F --> G
    G -->|محركات| H["تحقق من التوقيت والقنوات"]
    G -->|محاور| I["مزج افتراضي معلن"]
    I --> H
    H --> A
    A --> J["مسجّل الحقيقة للتقييم فقط"]
```

## الدعم الحالي ومسار التنفيذ

| النظام | SITL على الحاسوب | HITL على لوحة فعلية | أول دليل مطلوب قبل اعتماد الدعم |
|---|---|---|---|
| PX4 | [مربع فعلي في SITL وفقد GPS](px4-square.md) على Linux، إصدار 1.16.0 مع EKF2 | جسر Serial موجود لبناء يدعم محاكيًا خارجيًا. لا يمرّر P05 حاليًا | تمت [المقارنة الخارجية](px4-square.md#offboard-position-comparison). يبقى انجراف ملف GNSS المعاير |
| ArduPilot | [ArduCopter 4.7.3 on Linux](#arducopter-json) passed the GPS and simulated Vicon squares, fault tests and cold restart | Physical Simulation on Hardware requires an isolated board and compatible firmware. Untested. | Investigate the 10.10 m drift before contact in the GPS-loss run. |
| Betaflight | تشغيل `2025.12.2` على Linux. نجح الخمول ثم [اختبار الخرج بعد المزج](#native-mixer) عبر UDP | مخطّط. نتحقق من وجود واجهة حقن حساسات ومخارج افتراضية في الهدف، أو نجهّز بناء اختبار مخصّص | اختبار حلقة المعدلات على مركبة متحركة وتوقيت الرابط |
| INAV | تشغيل `9.0.1` على Linux. نجح الخمول ثم [اختبار المحركات الأربعة](#native-mixer) عبر MSPv2 | مخطّط على لوحة يتوافر في بنائها `USE_SIMULATOR` وتدعم تبادل `MSP_SIMULATOR` | فحص سلوك استعادة RC في حلقة مغلقة وتحديد سبب بقاء الخرج الخام نشطًا |
| ESP32 | نجح تشغيل مثال C++ على الحاسوب وترجمة مثال ESP-IDF 5.4.2 لمعالج ESP32 | سكتش Arduino وواجهة Serial تجريبيان. اختبار Linux بمنفذ افتراضي فقط. لم يُبنَ السكتش بأدوات Espressif ولم يُشغّل على شريحة | بناء Arduino IDE للهدف المحدد، إعادة تمرير سجل IMU، فحص المهل وعزل المخارج على اللوحة |
| فيرموير أو بورد مخصّصة | نموذج C99/C++11 عبر TCP محلي مع IMU وأربع قنوات افتراضية وتوسعة اختيارية للبوصلة والضغط والمدى وGNSS. يعمل دون تشغيل PX4 | نستخدم نفس تنسيق الرسائل على UART أو USB Serial مع بناء تجريبي. أي بروتوكول آخر يحتاج محوّلًا موافقًا | تشغيل مشروع مستقل على الحاسوب ثم اللوحة، وتسجيل نتائج مقارنة معروفة الحدود لكل إصدار |

وجود زر اتصال أو نجاح تبادل رسالة واحدة لا يكفي لاعتماد حلقة مغلقة. كل نتائج HITL على اللوحات الحقيقية ما زالت مفتوحة. يحتفظ P16 باختبارات الاستقرار الطويلة واستهلاك المعالج ومقارنة العتاد.

## خطوات إضافة فيرموير

1. **حدّد واجهة المحاكاة.** عند توفر واجهة معروفة، يترجم المحوّل رسائلها مباشرة. إذا كنت تملك المصدر، افصل قراءة الحساس والوقت وكتابة المشغلات عن خوارزمية التحكم. ملف `.bin` أو `.hex` لمعالج مختلف يحتاج عتادًا مناسبًا أو محاكيًا للمعالج والأجهزة الطرفية، مع وسيلة لإدخال القياسات وقراءة الأوامر. لا يُشغَّل الملف تلقائيًا.
2. **ثبّت مواصفات الجلسة.** سجّل النظام وإصداره وبصمة البناء واللوحة ونظام التشغيل والمركبة والبذرة. حدّد توافق معدّل العينة والمجالات والوحدات والإطارات ومالك الضوضاء. تحتفظ الواجهة العامة v1 بقياسات IMU في محاور FLU. تبقى إحداثيات الحقيقة خارج مدخل المتحكم.
3. **حدّد نوع الخرج.** إذا أرسل المتحكم قيم المحركات، طبّق خريطة قنواته مباشرة. إذا أرسل أوامر المحاور، استخدم مِزجًا افتراضيًا محدد الإصدار وسجّل حدود الاختبار. لا نخلط بين أوامر RC ومخارج المتحكم، ولا نطبّق المزج مرتين.
4. **شغّل على الحاسوب أولًا.** اختبر اتجاهات IMU والساعة وصفر الدفع ورفض الأوامر القديمة. أعد نفس التجربة بنفس المدخلات. ضع حدود الخطأ قبل مقارنة حسابات الحاسوب واللوحة. الإصدار التجريبي يقبل فقط Quad X، وعينة واحدة لكل 4 ms.
5. **حضّر تجربة اللوحة.** افصل المراوح والمشغلات وتغذية الدفع واعزل كل مخارج PWM وDShot في بناء الاختبار. راجع الهدف والاتصال قبل فتح المنفذ. تأكيد البروتوكول لا يكشف حالة الأسلاك. تظل القنوات افتراضية. أي غموض في العزل يوقف تجربة اللوحة.
6. **اختبر المهل في الزمن الحقيقي.** قِس زمن الذهاب والعودة وعمر العينة ووقت التنفيذ على اللوحة وفقد الإطارات. اختبر انقطاع الاتصال وإعادة التشغيل. لا تسمح بتسريع الساعة أو إعادة استخدام دفع سابق بعد إعادة الاتصال.
7. **انشر النتيجة حسب القدرة.** افصل إثبات النقل عن اختبار المعدلات والمزج وتقدير الحالة والملاحة وتجربة العتاد. لكل نتيجة سجل إعداد وتجربة ناجحة وحالة فشل قابلة للإعادة. تظل الخانة غير المختبرة مفتوحة.

## التشغيل من التطبيق

في تبويب **Autopilot** افتح **Firmware bench** واختر النظام والوضع. يستخدم المستمع المحلي عالم العلمين مع Quad X. يضبط ترتيب القنوات من مواضع المحركات واتجاه الدوران. يشغّل الزر مستمع المحاكي فقط. شغّل برنامج المتحكم على نفس الجهاز ثم استخدم **Stop bench** لإنهاء الجلسة. يبقى مسار ArduCopter على Windows مستقلًا. تسجّل شاشة HITL بيانات الوصلة المقترحة مؤقتًا وتوضح سبب حجب تشغيل اللوحة.

[دليل إعادة التجربة](../../scripts/alamein/firmware/README.md) · [بيانات التجربتين دون تسليح](evidence/P06-native.json) · [مرجع PX4](px4-square.md)

يسجّل التطبيق طلب كل جلسة مستمع محلي في مجلد `firmware-bench` داخل بيانات التطبيق. يتضمن السجل الإصدار المرجعي والبناء الذي أدخله المستخدم واللوحة والبروتوكول والقنوات والساعة ومصادر القياس والضوضاء والمزج وحالة إغلاق العملية. اسم البناء معلومة يصرّح بها المستخدم ولا يثبت وحده اتصال البرنامج. يقتصر التشغيل من الشاشة على محاكي محلي ويفتح المستخدم برنامجه الخارجي بشكل مستقل.

<a id="arducopter-json"></a>
## ArduCopter JSON

[Flight evidence and reproduction steps](arducopter-square.md) · [P07 measurements](evidence/P07/metrics.json) · [P07 idle checks](evidence/P07/idle/summary.json) · [Idle DataFlash](evidence/P07/idle/idle.BIN.xz)

| Tested configuration | Observed support | Remaining limits |
|---|---|---|
| Linux x86-64, ArduCopter 4.7.3, `d9c5097c` | Four PWM channels, JSON over UDP 9002 at 500 Hz after startup, scheduler at 250 Hz. The launcher uses a separate MAVLink TCP connection on 5761. | Bench runner only. No new desktop launch control. |
| EKF3 with GPS, one IMU, barometer and compass | Completed the reference square and landed. All five steady intervals passed. The compass fault and recovery were visible in DataFlash. | GPS loss triggered LAND with 10.10 m horizontal drift before ground contact. |
| EKF3 with simulated Vicon, GPS disabled | ODOMETRY supplied 2,427 paired position and velocity records over 96 s. Route RMSE was 0.14365 m. | Separate run. No physical motion capture or mid-flight source switch. |
| Transport faults | Duplicate frames replay the last response. Late or reset counters terminate the session. Only new valid frames extend the timeout. A cold restart returned idle. | No hot resume. Restart the simulator and firmware together. |
| Windows, other builds and physical HITL | Outside this Linux flight qualification. | Validate each build, host and isolated board separately. |

The disarmed link test uses UDP 14565 for MAVLink. The P07 rerun captured 27 heartbeats over 26.035 simulated seconds with idle PWM. Its [configuration](evidence/arducopter/defaults.parm) and [model](evidence/arducopter/model.json) document that test only. The P07 flight profiles and raw logs are linked in the report. Run one JSON client at a time. Betaflight also uses UDP 9002.

<a id="native-mixer"></a>
## اختبارات Quad X على Betaflight وINAV

شغّلنا نسختي Linux المستخدمتين في اختبار الخمول مرة ثانية. في هذه التجربة أرسلنا نبضات موجبة وسالبة على عصا التحكم ثم الجيروسكوب لكل محور على حدة، مع تثبيت اتجاه المركبة. نجحت الحالات الـ12 لكل نظام في اختبار الإشارة والمحور الغالب. عاد الخرج إلى الصفر مع أمر إيقاف عادي على رابط سليم. لا تقيس المنصة الثابتة ثبات الطيران أو دقة التتبع في حلقة مغلقة.

![استجابة المزج في الاتجاهين وأثر انقطاع RC على الخرج الخام والخرج بعد القطع](evidence/native-mixer/response.png)

| النظام | مصدر مخارج المحركات بعد المزج | ما سجّلناه في تجربة انقطاع RC |
|---|---|---|
| [Betaflight 2025.12.2](evidence/native-mixer/betaflight.csv) | أربع قيم من UDP 9002 بعد استعادة ترتيب المحركات | بقي الخرج الخام نشطًا حتى عودة مدخلات الإيقاف ثم وصل إلى الصفر |
| [INAV 9.0.1](evidence/native-mixer/inav.csv) | أول أربع قيم من `MSP_MOTOR` مع ضبط Quad X في ملف مؤقت. ظلت حقول المحاور في `MSP_SIMULATOR` صفرية مع إعداد المحركات فقط | انخفض الخرج الخام وظل غير صفري عند نهاية التسجيل، نحو 0.081 على المقياس المطبّع |

أوقفنا إرسال RC لمدة 1.2 ثانية مع استمرار الحساسات ثم أعدنا أوامر الخمول والإيقاف. قطع محوّل الاختبار الخرج الافتراضي بعد 100 مللي ثانية من آخر عينة RC في ساعة الاختبار. ظل الخرج بعد القطع صفرًا حتى نهاية الجلسة. لا تمثل قيمة الخرج المطبّعة نسبة دفع مقاسة. يقتصر القطع على محوّل الاختبار ولم نعدّل حماية الفيرموير أو نوصل لوحة حقيقية.

[القياسات وبصمات البناء](evidence/native-mixer/metrics.json) · [خطوات إعادة التشغيل وتعريف المحاور](../../scripts/alamein/firmware/README.md#active-quad-x-fixture)

## مراحل العمل

- **P06.0** اخترنا أبسط مثال مستقل لإثبات التبادل. [الكود](../../simulation-engine/engine-host/src/autopilot/custom.rs) و[الاختبار](../../scripts/alamein/benchmarks/phase6.py) و[القياسات](evidence/P06-custom.csv) متاحة للمراجعة. لا يتضمن المثال متحكم طيران كاملًا.
- **P06.1–6** تثبيت مرجع PX4. نسجّل أولًا اتصال الفيرموير الفعلي ثم قياسات EKF2 والمهمة. يظل تشغيل المسارات الأخرى مستقلًا عن إنجاز المربع.
- **P06.7–9** تعريف قدرات كل محوّل وتجهيز عينات بروتوكول من Betaflight وINAV. نجح تبادل الخمول واختبار استجابة المزج على منصة ثابتة. تظل تجربة الطيران في حلقة مغلقة مفتوحة. منفذ UDP رقم 9002 مستخدم في أكثر من مسار. لا يُحجز من متحكمين في الجلسة نفسها.
- **P06.10–13** توسيع الواجهة العامة للحساسات البطيئة وتوقيت العينات والتعريف بالقدرات. نختبر لوحة ESP32 ثم لوحة ثانية. توضح الواجهة القدرات المثبتة وسبب رفض أي إعداد غير متوافق.

## فحوصات الرسائل قبل توصيل الفيرموير

نجحت [ست حالات مستقلة](../../scripts/alamein/firmware/test_native_packets.py) على [أدوات تجهيز الرسائل](../../scripts/alamein/firmware/native_packets.py). تشمل مواضع الحقول، الوحدات، رفض حزمة تالفة وتمييز مخارج المحركات عن قيم المحاور. مدخلات هذه الاختبارات مصطنعة في محاور الهدف. تؤكد تجربة التشغيل التبادل في وضع السكون فقط. يبقى فحص إشارات المحاور أثناء الدوران ضمن A06.8 وA06.9.

## تفاصيل المراجعة الفنية

- [Betaflight SITL](https://betaflight.com/docs/development/autopilot/SITL_Autopilot_Testing_Gazebo) و[مسار المحاكاة في 2025.12.2](https://github.com/betaflight/betaflight/blob/2025.12.2/src/platform/SIMULATOR/sitl.c) و[تعريف الهدف](https://github.com/betaflight/betaflight/blob/2025.12.2/src/platform/SIMULATOR/target/SITL/target.h). نفحص حزم الحالة على 9003 وRC على 9004 ونختار مخرجًا واحدًا من 9001 أو 9002. يجب فحص `USE_IMU_CALC` قبل نسبة تقدير الاتجاه إلى الفيرموير. حقن اتجاه جاهز يغيّر معنى الاختبار.
- [معالج MSP في INAV 9.0.1](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/fc/fc_msp.c#L4178-L4354) و[تعريف الخيارات](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/fc/runtime_config.h) و[رقم الرسالة](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/msp/msp_protocol_v2_inav.h) و[منفذ TCP](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/drivers/serial_tcp.c). نراجع `HITL_USE_IMU` وفقد GPS ونطابق وحدات التسارع ومعدل الدوران. الرد في هذا المسار يعيد قيم التحكم المثبّتة للمحاور والدفع. توفر الأمر يعتمد على خيارات البناء.
- [PX4 Hardware Simulation](https://docs.px4.io/main/en/simulation/hardware) و[ArduPilot Simulation on Hardware](https://ardupilot.org/dev/docs/sim-on-hardware.html). عند اختيار Blaze تبقى الفيزياء عنده وحده، ويجب التحقق من أن اللوحة تقبل قياسات محاكٍ خارجي.
- [ESP-IDF على الحاسوب](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/host-apps.html). المثال الحالي يستخدم مترجم الحاسوب ومنافذ افتراضية. يبقى اختبار المشغلات وFreeRTOS وتوقيت الشريحة مرتبطًا بالهدف المختار.

![تغير القوة النوعية بعد استلام أوامر البرنامج المخصّص](evidence/P06-custom.png)
