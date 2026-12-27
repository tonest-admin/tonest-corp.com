// A route's owner ID, business number and display name never identify a wave.
window.createRouteVendors = function(root,search){
  const dialog=document.createElement("dialog");
  dialog.className="vendorDialog";
  dialog.setAttribute("aria-labelledby","vendorTitle");
  dialog.innerHTML=`<div class="vendorTop"><strong id="vendorTitle"></strong>
    <button type="button" class="btn">닫기</button></div>
    <input class="control" type="search" maxlength="80" autocomplete="off"
      aria-label="벤더 검색" placeholder="상호, 별칭 또는 사업자번호">
    <div class="vendorFeedback" role="status"></div>
    <div class="vendorResults"></div>`;
  document.body.append(dialog);
  const title=dialog.querySelector("strong"),input=dialog.querySelector("input");
  const feedback=dialog.querySelector(".vendorFeedback"),results=dialog.querySelector(".vendorResults");
  let editing=null,version=0,timer;
  function invalidate(){
    ++version;
    clearTimeout(timer);
    results.replaceChildren();
  }
  function close(){
    invalidate();
    editing=null;
    if(dialog.open)dialog.close();
  }
  dialog.querySelector("button").onclick=close;
  dialog.addEventListener("cancel",e=>{e.preventDefault();close();});
  dialog.addEventListener("keydown",e=>{
    e.stopPropagation();
    if(e.key==="Escape"&&!e.isComposing){e.preventDefault();close();return;}
    if(e.key==="Enter"&&!e.isComposing&&e.target===input){
      e.preventDefault();
      if(results.childElementCount===1)results.firstElementChild.click();
      else results.firstElementChild?.focus();
    }
  });
  const waves=[{wave:"2w",label:"주간"},{wave:"1w",label:"야간"}];
  for(const slot of waves){
    slot.key="vendor_"+slot.wave+"_id";
    const field=document.createElement("div");
    field.className="routeVendor";
    field.innerHTML=`<div class="vendorTop"><strong>${slot.label} 벤더</strong>
      <span class="vendorPending"></span></div>
      <div class="vendorLine"><button type="button" class="vendorChoice"><span></span><small></small></button>
      <button type="button" class="vendorClear">해제</button></div>`;
    slot.field=field;
    slot.choose=field.querySelector(".vendorChoice");
    slot.clear=field.querySelector(".vendorClear");
    slot.clear.setAttribute("aria-label",slot.label+" 벤더 해제");
    slot.choose.onclick=()=>{
      invalidate();
      editing=slot;
      title.textContent=slot.label+" 벤더 선택";
      input.value="";
      feedback.textContent="검색 결과에서 연결할 업체를 선택하세요.";
      dialog.showModal();
      input.focus();
    };
    slot.clear.onclick=()=>{slot.value=null;paint(slot);};
    root.append(field);
  }
  function changed(slot){
    return (slot.original?.id??null)!==(slot.value?.id??null) || (!!slot.original&&!slot.value);
  }
  function paint(slot){
    const {value,field,choose,clear,label}=slot;
    const name=value?.name||value?.nickname||(value?"미연결 업체":"벤더 검색");
    choose.querySelector("span").textContent=name;
    choose.querySelector("small").textContent=value?.business_number||"";
    choose.setAttribute("aria-label",label+" 벤더 선택 · "+name);
    choose.classList.toggle("emptyChoice",!value);
    clear.disabled=!value||choose.disabled;
    field.querySelector(".vendorPending").textContent=changed(slot)?(value?"변경 예정":"해제 예정"):"";
  }
  input.addEventListener("input",()=>{
    invalidate();
    const q=input.value.trim(),seq=version,slot=editing;
    feedback.textContent=q?"검색 중…":"상호, 별칭 또는 사업자번호를 입력하세요.";
    if(!q||!slot)return;
    timer=setTimeout(async()=>{
      try{
        const {rows}=await search(q);
        if(seq!==version||!dialog.open)return;
        feedback.textContent=rows.length?"검색 결과 "+rows.length+"건":"일치하는 벤더가 없습니다.";
        for(const vendor of rows){
          const item=document.createElement("button");
          item.type="button";
          const name=document.createElement("strong"),detail=document.createElement("small");
          name.textContent=vendor.name||vendor.nickname||"상호 미등록";
          const same=rows.some(v=>v.id!==vendor.id&&v.name===vendor.name&&v.business_number===vendor.business_number);
          detail.textContent=[vendor.nickname!==vendor.name?vendor.nickname:"",vendor.business_number,
            same?vendor.id:""].filter(Boolean).join(" · ");
          item.append(name,detail);
          item.onclick=()=>{
            if(seq!==version||slot!==editing)return;
            slot.value=vendor;
            paint(slot);
            close();
          };
          results.append(item);
        }
      }catch(error){
        if(seq===version)feedback.textContent=error.message||"벤더 검색에 실패했습니다.";
      }
    },220);
  });
  return {
    load(row,editable){
      close();
      for(const slot of waves){
        const wave=slot.wave;
        const id=row[slot.key]??null;
        const name=row["vendor_name_"+wave]||row["vendor_"+wave+"_name"];
        const business_number=row["vendor_business_number_"+wave];
        slot.original=slot.value=id||name||business_number?{id,name,business_number}:null;
        slot.choose.disabled=!editable;
        paint(slot);
      }
    },
    changes(){
      const fields={};
      for(const slot of waves)if(changed(slot))fields[slot.key]=slot.value?.id??null;
      return fields;
    }
  };
};
