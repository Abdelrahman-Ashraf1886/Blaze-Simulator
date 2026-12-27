# P06 · اختبار الفيرموير على الحاسوب وعلى اللوحة

**القرار** نختار الفيرموير ونوع التشغيل واللوحة كلًا على حدة. يحتفظ Blaze بالفيزياء والتصادمات والتوقيت وإنتاج الحساسات. يُضاف لكل بروتوكول محوّل صغير يتعامل مع رسائل الفيرموير ووحداته. يظل منطق التحكم داخل الفيرموير، ويُسجّل اسم الجزء المسؤول عن المزج في كل تجربة.

[الخطة ومعايير القبول](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md#p06) · [تشغيل عينة C وESP32](../../scripts/alamein/firmware/README.md) · [اختبار الحساسات](sensors.md) · [تشغيل الجسور الحالية](../guide/linux-autopilot.md)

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
| Betaflight | تشغيل `2025.12.2` على Linux. نجح الخمول و[اختبار المزج](#native-mixer) ثم [حلقة معدلات مغلقة](#closed-loop) عبر UDP (بناء SITL معدّل) | مخطّط. نتحقق من وجود واجهة حقن حساسات ومخارج افتراضية في الهدف، أو نجهّز بناء اختبار مخصّص | توقيت الرابط على لوحة، واكتشاف فقد RC (محاكي SITL لا يبلّغ عنه) |
| INAV | تشغيل `9.0.1` على Linux. نجح الخمول و[اختبار المحركات الأربعة](#native-mixer) ثم [حلقة معدلات مغلقة](#closed-loop) عبر MSPv2 (بناء SITL معدّل) | مخطّط على لوحة يتوافر في بنائها `USE_SIMULATOR` وتدعم تبادل `MSP_SIMULATOR` | لوحة فعلية وتوقيتها |
| ESP32 | نجح تشغيل مثال C++ على الحاسوب. بُني مثال ESP-IDF 5.4.2 وسكتش Arduino (مكوّن arduino-esp32 3.2.1) و[شُغّلا على ESP32 محاكى](#esp32-emulated) | لم يُشغّل أي شيء على شريحة فعلية. الوصلة التسلسلية بمهلة 4 ms لم تثبت حتى تحت المحاكاة | البناء من Arduino IDE، ثم إعادة تمرير سجل IMU وفحص المهل وعزل المخارج على اللوحة |
| فيرموير أو بورد مخصّصة | نموذج C99/C++11 عبر TCP محلي مع IMU وأربع قنوات افتراضية وتوسعة اختيارية للبوصلة والضغط والمدى وGNSS. و[متحكم مثال يثبّت المركبة](#example-controller). يعمل دون تشغيل PX4 | نستخدم نفس تنسيق الرسائل على UART أو USB Serial مع بناء تجريبي. أي بروتوكول آخر يحتاج محوّلًا موافقًا | تشغيل مشروع مستقل على الحاسوب ثم اللوحة، وتسجيل نتائج مقارنة معروفة الحدود لكل إصدار |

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

في نافذة إعداد الطيران فعّل **Use an autopilot** ثم اختر **SITL** أو **HITL** ونظام الطيران، واضغط **Start flight**. يتولى النظام المختار التحكم الكامل. يضبط التطبيق ترتيب القنوات من مواضع المحركات واتجاه الدوران، ويعمل مع Quad X. على Windows يشغّل التطبيق ArduCopter بنفسه. في PX4 والمتحكمات المخصصة شغّل برنامجك على نفس الجهاز ليتصل بالمنفذ المعروض. يفتح وضع HITL لوحة فعلية بعد تأكيد نزع المراوح في كل جلسة، ولم يُجرّب بعد على لوحة فعلية من التطبيق. أثناء الطيران يظهر العالم فقط، ويعرض المفتاح **F** البيانات ويفتح **Esc** القائمة. لا يستطيع Betaflight وINAV الطيران من التطبيق حتى الآن.

[دليل إعادة التجربة](../../scripts/alamein/firmware/README.md) · [بيانات التجربتين دون تسليح](evidence/P06-native.json) · [مرجع PX4](px4-square.md)

يسجّل التطبيق طلب كل جلسة مستمع محلي في مجلد `sitl/records` داخل بيانات التطبيق. يتضمن السجل الإصدار المرجعي والبناء الذي أدخله المستخدم واللوحة والبروتوكول والقنوات والساعة ومصادر القياس والضوضاء والمزج وحالة إغلاق العملية. اسم البناء معلومة يصرّح بها المستخدم ولا يثبت وحده اتصال البرنامج.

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

**تصحيح** كانت إشارة جيروسكوب pitch المرسلة إلى النظامين معكوسة (وإشارة التسارع إلى Betaflight أيضًا)، وكان معيار هذا الاختبار يقبل الإشارة المعكوسة. في الطيران المغلق تصبح تغذية راجعة موجبة وتقلب المركبة: [سجل التحقق السلبي](evidence/native-flight/wrong-pitch/metrics.json). صُحّح المحوّل والمعيار وأعيد تسجيل هذه البيانات.

![استجابة المزج في الاتجاهين وأثر انقطاع RC على الخرج الخام والخرج بعد القطع](evidence/native-mixer/response.png)

| النظام | مصدر مخارج المحركات بعد المزج | ما سجّلناه في تجربة انقطاع RC |
|---|---|---|
| [Betaflight 2025.12.2](evidence/native-mixer/betaflight.csv) | أربع قيم من UDP 9002 بعد استعادة ترتيب المحركات | بقي الخرج الخام نشطًا حتى عودة مدخلات الإيقاف ثم وصل إلى الصفر |
| [INAV 9.0.1](evidence/native-mixer/inav.csv) | أول أربع قيم من `MSP_MOTOR` مع ضبط Quad X في ملف مؤقت. ظلت حقول المحاور في `MSP_SIMULATOR` صفرية مع إعداد المحركات فقط | انخفض الخرج الخام وظل غير صفري عند نهاية التسجيل، نحو 0.081 على المقياس المطبّع ([السبب](#inav-idle)) |

أوقفنا إرسال RC لمدة 1.2 ثانية مع استمرار الحساسات ثم أعدنا أوامر الخمول والإيقاف. قطع محوّل الاختبار الخرج الافتراضي بعد 100 مللي ثانية من آخر عينة RC في ساعة الاختبار. ظل الخرج بعد القطع صفرًا حتى نهاية الجلسة. لا تمثل قيمة الخرج المطبّعة نسبة دفع مقاسة. يقتصر القطع على محوّل الاختبار ولم نعدّل حماية الفيرموير أو نوصل لوحة حقيقية.

[القياسات وبصمات البناء](evidence/native-mixer/metrics.json) · [خطوات إعادة التشغيل وتعريف المحاور](../../scripts/alamein/firmware/README.md#active-quad-x-fixture)

<a id="closed-loop"></a>
## حلقة المعدلات المغلقة على Betaflight وINAV

يحرّك Blaze مركبة Quad X بوزن 1 kg وينتج قياسات IMU محاكاة (وضع `calibrated`)، ويتولى الفيرموير تقدير الاتجاه وحلقة المعدلات والمزج، وتقود مخارج محركاته الأربعة المحركات في Blaze. الحقيقة تذهب للمقيّم فقط، ولا يُحقن أي اتجاه في الفيرموير. تسلّح المهمة المركبة وتصعد ثم تنفّذ نبضتين متعاكستين على كل محور وتنزع التسليح. وُضعت حدود القبول في [الكود](../../scripts/alamein/benchmarks/native_flight.py) قبل التشغيل المحتسب. نجحت الرحلات العشر (البذور 42 و7 و1234 و555 و9001 لكل نظام). ضُبطت المعاملات على البذرة 42 وحدها.

| النظام | متوسط المعدل ÷ المطلوب (roll وpitch) | yaw | ذروة roll وpitch ÷ المطلوب | ذروة yaw ÷ المطلوب |
|---|---|---|---|---|
| Betaflight 2025.12.2 | 1.04 إلى 1.09 | 0.99 إلى 1.13 | 1.10 إلى 1.17 | 1.10 إلى 1.17 |
| INAV 9.0.1 | 0.98 إلى 0.99 | 0.85 إلى 0.98 | 1.20 إلى 1.21 | 1.02 |

**حدّا التذبذب** أضيفا بعد المراجعة وقبل إعادة الضبط (الحدود السابقة دون تغيير). للمحور المطلوب: أقصى |معدل| من بداية النبضة حتى ثانية بعد تركها ≤ 130% من المطلوب S. ولكل حافة من الثلاث (0 إلى +S، ثم +S إلى -S بحجم 2S، ثم -S إلى 0) تجاوزٌ واحد على الأكثر لأكثر من 10% من حجم الحافة بعد الهدف في اتجاه الخطوة، ويُعد التجاوز منتهيًا حين يعود المعدل إلى ذلك الخط أو دونه. الطلب على yaw هو 60 deg/s فقط لضعف عزم yaw في هذا الهيكل.

### سبب تذبذب INAV السابق

في وضع HITL يكتب `MSP_SIMULATOR` قيمة الجيروسكوب في `gyro.gyroADCf` كل 4 ms (`src/main/fc/fc_msp.c`)، ثم يرشّح `gyroFilter()` المتغير نفسه في مكانه في كل دورة PID (`src/main/sensors/gyro.c`). الدورة الافتراضية 500 µs، فيتحرك مرشح 60 Hz خطوة واحدة فقط لكل عينة وبمعامل الدورة القصيرة (0.1586 المقاسة = 501/(2653+501))، أي ما يقارب 7 Hz. [تجارب بإعداد واحد متغير](evidence/native-flight/inav-ringing.json) على البذرة 42:

| التغيير عن الضبط السابق (P=30) | ذروة roll / pitch |
|---|---|
| دون تغيير | 2.18 / 2.20 |
| `gyro_main_lpf_hz` 0 | 1.23 / 1.27 |
| `looptime` 4000 | 1.32 / 1.34 |
| D صفر، أو CD صفر، أو دون iterm relax، أو P=20، أو I صفر | من 1.88 إلى 2.71 (تظل فاشلة) |

الضبط المعتمد: `looptime` 4000 (دورة واحدة لكل عينة) و P=22 لـroll وpitch. أثر جانبي مقاس عند `looptime` 4000: في نحو نصف الإطارات يُقرأ `MSP_MOTOR` قبل دورة PID لذلك الإطار، فيتأخر الأمر 4 ms إضافية. هذا الضبط خاص بمنصة المحاكاة ولا يُنقل إلى لوحة تُحدّث الجيروسكوب بمعدل الدورة.

![قبل: المنصة الثابتة دون دوران](evidence/P06-round2-before.png)
![بعد: حلقة المعدلات المغلقة](evidence/P06-round2-after.png)

**حدود الإثبات**
- البناءان معدّلان: [رقعة Betaflight](../../scripts/alamein/firmware/betaflight-2025.12.2-sitl.patch) تفعّل `USE_IMU_CALC` وتلغي GPS الافتراضي، و[رقعة INAV](../../scripts/alamein/firmware/inav-9.0.1-sitl.patch) وكلتاهما تجعل ساعة الفيرموير تتبع عينات المحاكي. ساعة الحاسوب كانت تسبب فقد RC كاذبًا تحت الحمل.
- معاملات PID ضُبطت لهذا الهيكل، وهي ليست معاملات افتراضية.
- الفيرموير مجدول من نظام التشغيل، لذا لا تتطابق الرحلات بتًا بتًا.
- لا يوجد تثبيت موقع أو ارتفاع. يستقبل INAV ضغطًا ثابتًا.
- لا تمثل هذه تجربة HITL ولا توقيت لوحة.

**فقد RC أثناء الطيران** تتوقف أوامر العصا عند 11 s وتستمر الحساسات. يقطع محوّل الاختبار خرجه بعد 96 ms في النظامين. الخرج الخام لـBetaflight لا يصل إلى الصفر خلال 6 s لأن دالة المستقبل في SITL (`sitl.c`، `rxRCFrameStatus`) تعيد دائمًا إطارًا مكتملًا، فلا يكتشف هذا البناء الفقد. أما INAV فيهبط ثم ينزع التسليح ويصل خرجه الخام إلى الصفر بعد 3.8 إلى 4.0 s. [القياسات](evidence/native-flight/metrics.json)

<a id="inav-idle"></a>
### لماذا يبقى خرج INAV عند 0.081

[تجربة](../../scripts/alamein/benchmarks/native_failsafe.py) على بناء INAV غير المعدّل تغيّر إعدادًا واحدًا في كل مرة ([النتائج](evidence/native-flight/inav-failsafe.json)):

| الإعداد المتغير | الخرج الخام عند النهاية | التسليح |
|---|---|---|
| الافتراضي | 0.081 | مسلّح |
| `throttle_idle` من 8% إلى 4% | 0.041 | مسلّح |
| `failsafe_throttle` إلى 1300 | 0.081 | مسلّح |
| `failsafe_stick_threshold` إلى 0 | 0 | منزوع |

- القيمة هي خمول المحرك: `throttle_idle` فوق `mincommand` في `src/main/flight/mixer.c:108-114`. تظل المحركات دائرة لأن المركبة مسلّحة.
- تبقى الحالة بعد عودة RC لأن الخروج من `FAILSAFE_LANDING` يتطلب تحريك العصا بقدر `failsafe_stick_threshold` (الافتراضي 50) في `src/main/flight/failsafe.c` (الدالة `failsafeCheckStickMotion`، السطور 325-339). أثناء failsafe يُتجاهل مفتاح نزع التسليح (`src/main/fc/fc_core.c`). عصا ممركزة ومطابقة لا تُخرج النظام من الحالة.

<a id="example-controller"></a>
## متحكم مثال بلغة C وC++

[example_controller.h](../../scripts/alamein/firmware/BlazeBench/example_controller.h) مستقل عن العيّنة، ويستخدم `blaze_v1.h` دون تعديل. يأخذ المحاور من IMU فقط: اتجاه الجاذبية وانحياز الجيروسكوب من فترة السكون، ثم الجيروسكوب وحده أثناء الطيران. تبدأ المركبة على منحدر 15° (roll أو pitch أو قطري). الحدود المثبتة: أقل من 3° خلال 3 s من التسليح والبقاء كذلك. النتيجة: 0.31 إلى 0.32 s، ثم أقل من 0.07°. تطابق التكرار وتطابق بناءا C99 وC++11، وفشل البناءان المعكوسا الإشارة كما يجب. [القياسات](evidence/native-controller/metrics.json) · [المشغّل](../../scripts/alamein/benchmarks/native_controller.py)

هذا اختبار SITL قصير. لا يقدّر الاتجاه على مدى طويل ولا يثبّت الموقع أو الارتفاع.

<a id="esp32-emulated"></a>
## ESP32 محاكى (QEMU)

شُغّلت صور Xtensa الفعلية على QEMU من Espressif. هذه محاكاة للمعالج، ولا تثبت توقيتًا أو UART أو عتادًا.

| الصورة | الإطارات | مطابقة بناء الحاسوب بتًا بتًا |
|---|---|---|
| مثال ESP-IDF (العينة) | 51 | 51 |
| سكتش Arduino دون تعديل | 51 | 51 |
| المتحكم المثال، ثلاث رحلات | 1751 لكل رحلة | كلها، ونجحت اختبارات المنحدر |

جرى التبادل في وضع lockstep عبر TCP مع تغيير بايت الوضع في رسالتي المصافحة فقط. في الوضع التسلسلي الصارم (4 ms) دون تعديل المحرك نجحت بعض المحاولات وفشلت أخرى. لم تُخفف المهلة. [القياسات](evidence/native-esp32/metrics.json)

## مراحل العمل

- **P06.0** اخترنا أبسط مثال مستقل لإثبات التبادل. [الكود](../../simulation-engine/engine-host/src/autopilot/custom.rs) و[الاختبار](../../scripts/alamein/benchmarks/phase6.py) و[القياسات](evidence/P06-custom.csv) متاحة للمراجعة. لا يتضمن المثال متحكم طيران كاملًا.
- **P06.1–6** تثبيت مرجع PX4. نسجّل أولًا اتصال الفيرموير الفعلي ثم قياسات EKF2 والمهمة. يظل تشغيل المسارات الأخرى مستقلًا عن إنجاز المربع.
- **P06.7–9** تعريف قدرات كل محوّل وتجهيز عينات بروتوكول من Betaflight وINAV. نجح تبادل الخمول واختبار المزج ثم حلقة المعدلات المغلقة في SITL. يظل HITL على لوحة فعلية مفتوحًا. منفذ UDP رقم 9002 مستخدم في أكثر من مسار. لا يُحجز من متحكمين في الجلسة نفسها.
- **P06.10–13** توسيع الواجهة العامة للحساسات البطيئة وتوقيت العينات والتعريف بالقدرات. نختبر لوحة ESP32 ثم لوحة ثانية. توضح الواجهة القدرات المثبتة وسبب رفض أي إعداد غير متوافق.

## فحوصات الرسائل قبل توصيل الفيرموير

نجحت [تسع حالات مستقلة](../../scripts/alamein/firmware/test_native_packets.py) على [أدوات تجهيز الرسائل](../../scripts/alamein/firmware/native_packets.py). تشمل مواضع الحقول، الوحدات، رفض حزمة تالفة وتمييز مخارج المحركات عن قيم المحاور. مدخلات هذه الاختبارات مصطنعة في محاور الهدف. فحص إشارات المحاور أثناء الدوران تم في [حلقة المعدلات المغلقة](#closed-loop).

## تفاصيل المراجعة الفنية

- [Betaflight SITL](https://betaflight.com/docs/development/autopilot/SITL_Autopilot_Testing_Gazebo) و[مسار المحاكاة في 2025.12.2](https://github.com/betaflight/betaflight/blob/2025.12.2/src/platform/SIMULATOR/sitl.c) و[تعريف الهدف](https://github.com/betaflight/betaflight/blob/2025.12.2/src/platform/SIMULATOR/target/SITL/target.h). نفحص حزم الحالة على 9003 وRC على 9004 ونختار مخرجًا واحدًا من 9001 أو 9002. يجب فحص `USE_IMU_CALC` قبل نسبة تقدير الاتجاه إلى الفيرموير. حقن اتجاه جاهز يغيّر معنى الاختبار.
- [معالج MSP في INAV 9.0.1](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/fc/fc_msp.c#L4178-L4354) و[تعريف الخيارات](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/fc/runtime_config.h) و[رقم الرسالة](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/msp/msp_protocol_v2_inav.h) و[منفذ TCP](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/drivers/serial_tcp.c). نراجع `HITL_USE_IMU` وفقد GPS ونطابق وحدات التسارع ومعدل الدوران. الرد في هذا المسار يعيد قيم التحكم المثبّتة للمحاور والدفع. توفر الأمر يعتمد على خيارات البناء.
- [PX4 Hardware Simulation](https://docs.px4.io/main/en/simulation/hardware) و[ArduPilot Simulation on Hardware](https://ardupilot.org/dev/docs/sim-on-hardware.html). عند اختيار Blaze تبقى الفيزياء عنده وحده، ويجب التحقق من أن اللوحة تقبل قياسات محاكٍ خارجي.
- [ESP-IDF على الحاسوب](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/host-apps.html). المثال الحالي يستخدم مترجم الحاسوب ومنافذ افتراضية. يبقى اختبار المشغلات وFreeRTOS وتوقيت الشريحة مرتبطًا بالهدف المختار.

![تغير القوة النوعية بعد استلام أوامر البرنامج المخصّص](evidence/P06-custom.png)
