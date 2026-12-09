import {
	ADDITION,
	Brush,
	Evaluator,
	INTERSECTION,
	REVERSE_SUBTRACTION,
	SUBTRACTION,
} from '../src';
import { BoxGeometry, MeshStandardMaterial } from 'three';

function makeMultiMaterialBox( x = 0 ) {

	const materials = [];
	for ( let i = 0; i < 6; i ++ ) {

		const material = new MeshStandardMaterial();
		material.name = `material_${ i }`;
		materials.push( material );

	}

	const brush = new Brush( new BoxGeometry(), materials );
	brush.position.x = x;
	brush.updateMatrixWorld();
	return brush;

}

function validate( target ) {

	const { groups, index, drawRange, attributes } = target.geometry;
	let total = 0;
	for ( const group of groups ) {

		expect( group.count ).toBeGreaterThan( 0 );
		expect( group.start ).toBe( total );
		total += group.count;

	}

	expect( total ).toBe( drawRange.count );
	for ( let i = 0; i < drawRange.count; i ++ ) {

		expect( index.array[ i ] ).toBeLessThan( attributes.position.count );

	}

	if ( groups.length === 0 ) {

		expect( target.material ).toEqual( [] );

	}

}

describe( 'Evaluator with CDT clipping', () => {

	it( 'batch results stay consistent with the CDT splitter.', () => {

		const evaluator = new Evaluator();
		evaluator.useCDTClipping = true;
		expect( evaluator.useCDTClipping ).toBe( true );

		const a = makeMultiMaterialBox( 0 );
		const b = makeMultiMaterialBox( 0.25 );

		const targets = [ new Brush(), new Brush(), new Brush(), new Brush() ];
		evaluator.evaluate(
			a,
			b,
			[ SUBTRACTION, INTERSECTION, ADDITION, REVERSE_SUBTRACTION ],
			targets,
		);

		targets.forEach( target => {

			validate( target );
			expect( target.geometry.drawRange.count ).toBeGreaterThan( 0 );

		} );

	} );

	it( 'empty intersection is clean with the CDT splitter.', () => {

		const evaluator = new Evaluator();
		evaluator.useCDTClipping = true;

		const a = new Brush( new BoxGeometry() );
		a.position.x = - 5;
		a.updateMatrixWorld();
		const b = new Brush( new BoxGeometry() );
		b.position.x = 5;
		b.updateMatrixWorld();

		const target = new Brush();
		evaluator.evaluate( a, b, INTERSECTION, target );
		validate( target );
		expect( target.geometry.drawRange.count ).toBe( 0 );

	} );

} );
