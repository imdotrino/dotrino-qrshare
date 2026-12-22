package com.dotrino.qrshare

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

// Plain native views, no AppCompat nor Material (CONVENCIONES §16.2), with the «Cool & Cozy»
// shapes: pills and 16 dp cards. The same helpers as Songbook.

fun Context.px(v: Number) = (v.toFloat() * resources.displayMetrics.density).toInt()

fun rounded(color: Int, radius: Int, stroke: Int = 0, strokeColor: Int = 0) = GradientDrawable().apply {
    cornerRadius = radius.toFloat(); setColor(color)
    if (stroke > 0) setStroke(stroke, strokeColor)
}

fun Context.label(text: String, sp: Float, color: Int = R.color.n_text, bold: Boolean = false, center: Boolean = false) = TextView(this).apply {
    this.text = text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
    setTextColor(getColor(color))
    if (bold) setTypeface(typeface, Typeface.BOLD)
    if (center) gravity = Gravity.CENTER_HORIZONTAL
    setLineSpacing(0f, 1.15f)
}

/** A pill button. [filled] = the main action. */
fun Context.pill(text: String, filled: Boolean = false, onClick: () -> Unit) = TextView(this).apply {
    this.text = text
    gravity = Gravity.CENTER
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
    setTypeface(typeface, Typeface.BOLD)
    setTextColor(getColor(if (filled) R.color.n_on_accent else R.color.n_text))
    background = if (filled) rounded(getColor(R.color.n_accent), px(24)) else rounded(getColor(R.color.n_card), px(24), px(1), getColor(R.color.n_line2))
    setPadding(px(20), px(12), px(20), px(12))
    isClickable = true; isFocusable = true
    setOnClickListener { onClick() }
}

fun Context.card() = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    background = rounded(getColor(R.color.n_card), px(16))
    elevation = px(1).toFloat()
    setPadding(px(16), px(14), px(16), px(14))
}

fun LinearLayout.add(v: View, top: Int = 0, width: Int = ViewGroup.LayoutParams.MATCH_PARENT, height: Int = ViewGroup.LayoutParams.WRAP_CONTENT) =
    addView(v, LinearLayout.LayoutParams(width, height).apply { topMargin = context.px(top); gravity = Gravity.CENTER_HORIZONTAL })
