/**
 * A STARTER list of well-known, clinically important interactions so the till can warn on
 * day one. It is not exhaustive: pharmacists should review it and add their own in
 * Safety → Interactions. Names are generic (active ingredient), lower case.
 */
export const STARTER_INTERACTIONS: Array<[string[], string[], 'MAJOR' | 'MODERATE' | 'MINOR', string]> = [
  [['warfarin'], ['aspirin', 'ibuprofen', 'diclofenac', 'naproxen', 'indomethacin'], 'MAJOR', 'Higher risk of serious bleeding. Avoid unless a prescriber has approved; prefer paracetamol for pain.'],
  [['warfarin'], ['metronidazole', 'fluconazole', 'miconazole'], 'MAJOR', 'Strongly raises warfarin effect (INR) — bleeding risk. Refer to the prescriber.'],
  [['warfarin'], ['ciprofloxacin', 'erythromycin', 'clarithromycin', 'cotrimoxazole', 'sulfamethoxazole'], 'MODERATE', 'Can raise warfarin effect (INR). Advise extra monitoring.'],
  [['sildenafil', 'tadalafil'], ['glyceryl trinitrate', 'isosorbide dinitrate', 'isosorbide mononitrate'], 'MAJOR', 'Dangerous drop in blood pressure. Do not combine.'],
  [['simvastatin', 'atorvastatin'], ['clarithromycin', 'erythromycin', 'ketoconazole', 'itraconazole'], 'MAJOR', 'Risk of severe muscle damage (rhabdomyolysis). Pause the statin or choose another antibiotic/antifungal.'],
  [['tramadol'], ['fluoxetine', 'sertraline', 'paroxetine', 'amitriptyline', 'citalopram'], 'MAJOR', 'Risk of serotonin syndrome and seizures.'],
  [['methotrexate'], ['trimethoprim', 'cotrimoxazole', 'sulfamethoxazole'], 'MAJOR', 'Risk of serious bone-marrow toxicity.'],
  [['methotrexate'], ['ibuprofen', 'diclofenac', 'naproxen', 'aspirin'], 'MAJOR', 'NSAIDs can raise methotrexate levels — toxicity risk.'],
  [['lisinopril', 'enalapril', 'captopril', 'losartan'], ['spironolactone', 'potassium chloride', 'amiloride'], 'MAJOR', 'Risk of dangerously high potassium (hyperkalaemia).'],
  [['lisinopril', 'enalapril', 'captopril', 'losartan', 'furosemide', 'hydrochlorothiazide'], ['ibuprofen', 'diclofenac', 'naproxen'], 'MODERATE', 'NSAIDs reduce the blood-pressure effect and can harm the kidneys. Prefer paracetamol.'],
  [['ciprofloxacin', 'levofloxacin'], ['aluminium hydroxide', 'magnesium hydroxide', 'magnesium trisilicate', 'calcium carbonate', 'ferrous sulphate', 'ferrous fumarate', 'zinc sulphate'], 'MODERATE', 'Absorption of the antibiotic is blocked. Take the antibiotic 2 hours before or 6 hours after.'],
  [['doxycycline', 'tetracycline'], ['aluminium hydroxide', 'magnesium hydroxide', 'calcium carbonate', 'ferrous sulphate', 'ferrous fumarate', 'zinc sulphate'], 'MODERATE', 'Absorption of the antibiotic is blocked. Separate doses by at least 2–3 hours.'],
  [['rifampicin', 'carbamazepine', 'phenytoin', 'efavirenz'], ['ethinylestradiol', 'levonorgestrel', 'norethisterone'], 'MAJOR', 'Hormonal contraception may fail. Advise an additional or alternative method.'],
  [['clopidogrel'], ['omeprazole', 'esomeprazole'], 'MODERATE', 'May reduce clopidogrel effect. Pantoprazole is usually preferred.'],
  [['digoxin'], ['amiodarone', 'verapamil', 'clarithromycin'], 'MAJOR', 'Raises digoxin levels — toxicity risk.'],
  [['lithium'], ['ibuprofen', 'diclofenac', 'naproxen', 'hydrochlorothiazide', 'lisinopril', 'enalapril'], 'MAJOR', 'Raises lithium levels — toxicity risk.'],
  [['allopurinol'], ['azathioprine', 'mercaptopurine'], 'MAJOR', 'Severe bone-marrow toxicity. Dose must be reduced by the prescriber.'],
  [['theophylline', 'aminophylline'], ['ciprofloxacin', 'erythromycin', 'clarithromycin'], 'MAJOR', 'Raises theophylline levels — risk of fits and heart rhythm problems.'],
  [['ibuprofen', 'diclofenac', 'naproxen', 'aspirin'], ['prednisolone', 'dexamethasone'], 'MODERATE', 'Higher risk of stomach bleeding. Consider a stomach-protecting medicine.'],
  [['ibuprofen'], ['diclofenac', 'naproxen', 'aspirin', 'piroxicam'], 'MODERATE', 'Two anti-inflammatory painkillers together — more side effects, no extra benefit.'],
  [['metformin'], ['alcohol'], 'MODERATE', 'Risk of lactic acidosis with heavy alcohol use.'],
  [['metronidazole', 'tinidazole'], ['alcohol'], 'MAJOR', 'Severe vomiting/flushing reaction with alcohol — avoid alcohol during and 48 hours after.'],
];
