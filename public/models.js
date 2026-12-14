// モデルと effort の選択欄の組み立て。ダッシュボードと会話画面で使う。
// data はサーバから届く { models, defaultEfforts }。値が空の選択肢は「既定」（claude に付けない）。
// effort の候補はモデルごとに違うため、モデルを変えたら作り直し、無くなった段階なら既定に戻す。
window.ModelSelect = (() => {
  const { t } = window.I18N;
  const option = (value, label, title) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    if (title) o.title = title;
    return o;
  };

  const renderEfforts = (modelSelect, effortSelect, data) => {
    const current = effortSelect.value;
    const choice = data.models.find((m) => m.value === modelSelect.value);
    const efforts = choice ? choice.efforts : data.defaultEfforts;
    effortSelect.replaceChildren(option('', t('model.default')), ...efforts.map((e) => option(e, e)));
    effortSelect.value = efforts.includes(current) ? current : '';
  };

  const render = (modelSelect, effortSelect, data) => {
    const current = modelSelect.value;
    const more = document.createElement('optgroup');
    more.label = t('model.more');
    more.append(...data.models.filter((m) => m.more).map((m) => option(m.value, m.name, m.description)));
    modelSelect.replaceChildren(
      option('', t('model.default')),
      ...data.models.filter((m) => !m.more).map((m) => option(m.value, m.name, m.description)),
      ...(more.children.length ? [more] : []),
    );
    modelSelect.value = data.models.some((m) => m.value === current) ? current : '';
    renderEfforts(modelSelect, effortSelect, data);
  };

  return { render, renderEfforts };
})();
